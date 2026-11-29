# Application Map: Ledger (Ledger-Assistant)

Personal budgeting and long-range planning with LEA, an assistant you talk to by text or voice that changes the records for you. One Rust program: the sync server, LEA's record tool, and the web app built in (the product on the iPhone and the Mac as a home-screen web app). A rewrite of an earlier version (Node/SQLite server + React web app + SwiftUI app; not in this repository) with the same screens, numbers and data.
Build/run: `cargo run --release` (port 4790, data in `LEDGER_DATA`, default `~/.local/share/Ledger`). The build runs `tsc` on `web/` (installing the pinned compiler with `npm ci` the first time) and embeds the result.
Test: `cargo test --release` (Rust unit tests per module, the confidentiality check (`checks::tests`), the research pipeline replayed against the original server's recorded runs, + `tests/web_core.rs`, which compiles `web/tests/core` with `tsc` and runs them with Node's built-in test runner) · type check only: `npx tsc -p web --noEmit`.
Last verified: 2026-11-29 · public release (synthetic test data, confidentiality check, MIT)

## Layout

| Path | Responsibility |
| --- | --- |
| `Cargo.toml` | One dependency: `rusqlite` (`bundled`). Why: SQLite is what the existing `ledger.db`/`investments.sqlite` are, the standard library has no SQLite, and there is no official SQLite crate, so the de facto driver; `bundled` compiles SQLite in, so nothing is needed on the machine. Nothing else from crates.io. |
| `build.rs` | Compiles `web/` with the pinned `tsc` into `$OUT_DIR/web`, wraps each `web/src/**/x.css` as a module `x.css.js`, copies `web/public` and `web/index.html`, and writes `web_assets.rs` (every file as `include_bytes!` plus a content `VERSION`). |
| `src/main.rs` | Entry: `ledger` (serve), `ledger lea-tool …`, `ledger import-legacy …`, `ledger confidential-hash …`; wires the services, Plaid's 6-hourly sync, the 60 s investments tick. |
| `src/http.rs` | `std::net` HTTP/1.1 server (thread per connection, keep-alive, length or chunked bodies), `Request`/`Response`, URL/query helpers. |
| `src/server.rs` | Every route (see Contracts), auth (`authorized`, `from_this_machine`), request log. Tests: server + web serving. |
| `src/web.rs` | Serves the embedded app (or `LEDGER_WEB` folder): extension-less paths → `index.html`, ETag = build version (304s), `/asset-manifest.json` and `/sw.js` (version written in) for the offline worker. |
| `src/json.rs` | JSON `Value`, parser, writer. Objects keep JavaScript's key order (array-index keys first, ascending, then insertion order) and numbers print as JavaScript prints them, so stored and served JSON is byte-for-byte the Node server's. `js_string`, `obj!`. |
| `src/db.rs` | `ledger.db`: `records` (type, id, data, updated_at, deleted, seq, device) last-writer-wins, `kv` (`access.token`, `lea.thread`, `lea.history`); `invalid()` record validation (`RECORD_TYPES`). Same schema as before. |
| `src/lea.rs`, `src/lea/*.txt` | LEA: the prompt texts (`rules.txt`, `execution.txt`, `start.txt`, `prompt.txt`, extracted verbatim from the Node server; `execution.txt` now describes this build instead of TestFlight), `SCHEMA` + `build_record`/`apply_changes` (all-or-nothing), `reply_text`/`parse_reply`, `start_message`/`followup_message` (fitted under `MESSAGE_LIMIT`), the job queue (one at a time, `lea.history`, interrupted jobs marked failed), one continuous T3 thread (`lea.thread`), `categorize` (batch for the suggester), attachments, `tool_main` (the `lea-tool` subcommand). Tests in `src/lea/tests.rs`. |
| `src/transcribe.rs` | Whisper: `ffmpeg` → 16 kHz WAV → `whisper-cli` with `LEDGER_WHISPER_MODEL` and a vocabulary prompt; `clean_transcript`. |
| `src/plaid.rs`, `src/plaid/tests.rs` | Plaid: config (`plaid.env`), Hosted Link (`create_link` → background `watch_link` → `complete_link`), `/transactions/sync` → records (keeps the user's review), card/loan terms (`debt_terms`, `plaid_terms`), consent (`wanted`, `read_consent`), statements (fetch, read, check), AES-256-GCM tokens (`plaid.key`), `route()` for `/api/plaid*` and `/api/categorize*`. Tests include the statement reader. |
| `src/statements.rs` | Statement text (`pdftotext -layout`) → `read_statement` (period, balances, payments, purchases, interest, minimum, due date, interest table), `statement_terms`, `check_statement`. `READER_VERSION`. |
| `src/categorizer.rs` | The classifier: merchant memory with amount cuts, merchant families, hashed sparse softmax; `js_exp` (V8's `Math.exp`) so confidences are bit-identical to the Node server's. |
| `src/suggest.rs` | `Suggester`: trains on confirmed transactions, suggests (memory/classifier ≥ 0.6, else LEA batch), `AUTO_ACCEPT` 0.97, `resuggest`, debounced retrain. |
| `src/checks.rs`, `checks/confidential-terms.txt` | The confidentiality check: no protected term in any file Git tracks or would add (`git ls-files`). Terms are SHA-256 hashes of their words (`i` lowercased, `c` as written), plus a private plain-text list outside the repo for guessable terms (`CONFIDENTIAL_TERMS_FILE`, else `~/.config/ledger/confidential-terms.txt`); non-documentation IPv4 addresses fail too. `LICENSE` is exempt (it names the copyright holder). |
| `src/legacy.rs` | `map_legacy_planner` (old LedgerAutomated plan → records) and `import-legacy`. |
| `src/crypto.rs` | SHA-256, AES-256-GCM (spec test vectors), `seal`/`open` in the stored token format base64(iv ‖ tag ‖ ciphertext). |
| `src/jsmath.rs` | fdlibm `expm1`/`log1p`/`exp` as V8 computes them (the C library rounds differently); checked against Node on fixtures in `tests/fixtures/js-*.txt`. |
| `src/regex.rs` | A small regular-expression engine with JavaScript's syntax and meaning (classes, groups, named groups, lookaround, lazy quantifiers, `\b`, `\p{L}`, flags `gimsuy`), used by the ported statement and research code. |
| `src/util.rs` | Randomness (`/dev/urandom`), UUIDs, base64/hex, ISO times, Eastern-time parts with US DST, `write_private` (0600). |
| `src/investments/` | Investments (see its section below). |
| `web/` | The web app: TypeScript/TSX compiled by `tsc` only. Its own map: [docs/map/web.md](docs/map/web.md). `package.json` has one dev dependency (`typescript` 7.0.2, exact). |
| `tests/web_core.rs`, `tests/fixtures/` | The web core tests from `cargo test`; math fixtures (`js-*.txt`); `statement-texts/` (two banks' statement wording with invented figures, read by `src/plaid/tests.rs`); `fixtures/research/scenario-*.json` (synthetic companies ACME/BOLT) are runs of the original TypeScript investments service: every model response keyed by the SHA-256 of its prompt (or Claude request body) and the whole store after each step. All test data is invented (see Invariants). |

### `src/investments/`

| File | Responsibility |
| --- | --- |
| `mod.rs` | `Investments`: `state()` (what the screen shows: portfolio with bet overrides, reports with entry prices/CAGRs/daily valuation, history digests, tickets), `scores()`, `past()`, `configure`, `set_bet`, connect/complete/disconnect, `preview`/`confirm` (exact limit orders: preview is read-only, confirmation re-checks funds and open orders, marks `submitting` before the single `place`), `tick()`, `route()`, `oauth_callback`, `follow_brokerage`. |
| `store.rs` | `investments.sqlite` `state` key/value table (same file as before). One connection for all threads: `transaction` belongs to the thread that began it (others wait; nested calls are savepoints), `draft` runs work and undoes it. |
| `model.rs` | 2030 horizon (`TARGET_END`), `entry_prices`, US market holidays, `research_window` (8:30 AM and 5:00 PM Eastern every market day), `company_count`, `InvestmentError` with `Kind` (validation, execution/retryable, window, lane closed, Claude failure, correction, rejection, cut-over expiry). |
| `companies.rs` | Optional per-company research settings from `<data>/research-companies.json` (`tiers`: Method 3 tier 1–4; `agencies`: Federal Register slugs seeded on the first Phase 2 run), loaded once in `main`; empty without the file. `method3::tier_of` and `federal::seed_agencies` read it. |
| `method3.rs` | Forecast roll-forward, exit multiple, EV debt discount, bounds, case value (floor/P-E/EV/P-TBV), rate step and sensitivity, total return, value today, tiers, noise bands. |
| `phase3.rs` | Stored forecasts, `forecast_values`, `with_reported`, `daily_valuation`, `validate_reconciled_forecast`, `value_forecast`, canonical evidence IDs, `method3_bridge`, `cutover_noise_bands`. |
| `validate.rs` | Reading model output: `validate_report` (Methods 1–2, leadership and expert sections rendered), `validate_routine`, `validate_reconcile`, `validate_fresh`; `case_value`, `scenario_weights`. |
| `review.rs`, `deltas.rs`, `fresh.rs`, `watches.rs`, `register.rs` | A review's record (outcome, bridge in cents, held-out effects, provenance, kept series); routine deltas (`apply_deltas`, open deltas, median); fresh triggers, row diffs, reconciliation, adoption, median; watches and their checks; the evidence register (documents, dispositions, watch starts, late items). |
| `scores.rs` | Run scores, quarter scores (reported vs Ledger vs consensus), factor Brier scores. |
| `prompts.rs`, `prompt_text.rs`, `claude_prompts.rs`, `prompts/claude-*.txt` | GPT prompts and JSON schemas, evidence packets, `run_public_research` (`codex exec`); Claude system prompts (verbatim from the original) and packets. `prompt_text.rs` was generated from the original TypeScript; the prompt hashes stored in provenance are pinned by tests. |
| `claude.rs`, `json_output.rs`, `lane.rs`, `batch.rs` | The Claude lane: Messages API streamed through `curl` (SSE assembled like the SDK), `run_call` (web search/fetch, `submit_report`, two corrections), schema check; lane settings (`LEDGER_RESEARCH_*`), quota/unavailable closing, usage per model, digest sentences; the run window with the GPT queue (rate-limit halving) and the Claude priority queue (short waits, requeues). |
| `pipeline.rs` | The research run (`run_research`): portfolio, discovery, quotes, yield, Stock Analysis, Federal Register, rates step, Method 3 selection, company reviews on threads (Method 2 reports; Method 3 routine/fresh with reconcile and median draws) through the lane ladder (Claude twice, then GPT), retry passes, failures, digest, Method 1→2 switch, watchlist, scores, checkpoint. Shared helpers (history, series, archives, evaluators). |
| `cutover.rs` | The Method 3 cut-over: three fresh draws per company saved as they arrive, quota pauses, expiry, then the median of each becomes its Method 3 value. |
| `stockanalysis.rs`, `federal.rs`, `since.rs`, `holdings.rs`, `risk.rs` | Stock Analysis forecast pages (embedded literal parser), Federal Register documents and agency slugs, the 10-year yield and moves since the last review, SPYG holdings (`unzip` for `.xlsx`), weekly beta and allocation. |
| `broker.rs` | Robinhood: encrypted `Vault` (`robinhood-oauth.enc` + `.key`), OAuth discovery/registration/PKCE/token/refresh, MCP Streamable HTTP session (`tools/list`, `tools/call`), read allowlist, `order_arguments`, `read_portfolio`, `read_quotes`. |
| `research.rs` | Jobs: `start` (positions refresh, or a research run with its checkpoint), `Hooks` (research, Claude client, outside sources; replaced in tests), evidence register tables, series points. |
| `url.rs`, `format.rs` | WHATWG URL parsing as research URLs need it; `Intl.NumberFormat` rounding and formats (ICU rounds the shortest decimal). |
| `tests_method3.rs`, `tests_pipeline.rs` | Method 3 tests; the research pipeline replayed against `tests/fixtures/research/` (same responses, clock, IDs and broker as the original; the store must match). |

## Entry points

- Server: `ledger` (`src/main.rs`). Env: `PORT` (4790), `HOST` (0.0.0.0), `LEDGER_DATA`, `LEDGER_WEB` (serve a compiled folder), `LEDGER_TRUST_LOCAL=0`, `LEDGER_LOG_REQUESTS=0`, `LEDGER_SYNC_HOURS` (6), `LEDGER_PLAID_ENV` (path), `LEDGER_WHISPER_MODEL`, `T3_CLI`, `LEA_T3_PROJECT` (required for LEA; no default), `LEDGER_APP_ROOT` (the folder LEA may edit), `LEDGER_CODEX_BINARY`, `LEDGER_CLAUDE_BASE_URL`, `LEDGER_CLAUDE_KEY_FILE`, `CONFIDENTIAL_TERMS_FILE` (the check's private list).
- LEA's tool: `ledger lea-tool apply|show --key <key> [--port N] …` (posts to `127.0.0.1:<port>/api/lea/tool/*`). The prompt names this program with its absolute path (`tool_command`).
- Import: `ledger import-legacy [old ledger.db] [--force]`.
- Confidentiality: `ledger confidential-hash [--case] TERM` prints the line for `checks/confidential-terms.txt`; the check itself is `cargo test --release confidential`.
- Background: Plaid sync 60 s after start then every `LEDGER_SYNC_HOURS`; investments `tick()` every 60 s; LEA worker thread; classifier retrain 5 s after a categorizing change.

## Key flows

- **Edit → sync**: the page stages an envelope (monotonic `updatedAt`) → `POST /api/records` (LWW `upsert`; newer stored copies come back as `conflicts`) → `GET /api/records?after=cursor` pages → merged → rebuilt. The page keeps its copy in IndexedDB (`web/src/data/local.ts`), so it opens offline and pushes edits made offline later.
- **LEA request**: chat or voice (`MediaRecorder` → `POST /api/lea/audio` → `transcribe`) → `Lea::submit` → worker → `converse`: first message `start_message` via `t3 thread start --wait --json --title … <project> -`, later ones `followup_message` via `t3 thread send --wait --json <id> -` (env without `T3CODE_THREAD_ID`) → the model runs `ledger lea-tool apply` (key valid only while its request runs, loopback only) → `apply_changes` (device `lea`) → reply text (a ```lea block is applied only when no tool call happened) → the page polls `GET /api/lea/:id` and syncs.
- **Bank import**: `POST /api/plaid/link` → Hosted Link page → `watch_link` polls `/link/token/get` → exchange → encrypted token → `sync` → new transactions get suggestions (≥ 0.97 accepted, else `reviewed: false` → To review) → confirmations retrain.
- **Statements**: per sync, new statements are downloaded to `<data>/statements/<bank>/<mask>-<y>-<m>.pdf`, read with `pdftotext`, kept in `plaid_statements`; a card's rate/minimum come from its latest statement only where `/liabilities/get` gave none.
- **Investments**: `GET /api/investments` → `state()`; refresh → job: read portfolio (MCP) → SPYG holdings → enrichment → `portfolio` saved → accounts that follow Robinhood take its value.
- **Research run** (`tick()` at 8:30 AM/5:00 PM Eastern on market days, or `POST /api/investments/research`): `research::start` (checkpoint) → `pipeline::run_research`: portfolio → discovery (`prompts`/`claude_prompts`) → quotes, yield (FRED), Stock Analysis, Federal Register → rates step (Method 3) → fresh selection → one thread per company: lane ladder (`Lanes::ladder_attempt`; Claude through `batch.claude_call` → `claude::run_call`, GPT through `batch.call` → `codex`) → `validate`/evaluators → `review_of` → one store transaction (reports, archive, series, history digest, register, scores, checkpoint) → retry passes → failures and lane sentences in the digest → watchlist and scores → `completedRun` or back-off.
- **Method 3 cut-over** (`POST /api/investments/research/cutover`, market closed): packets saved in `method3Cutover` → 3 fresh draws per company → median → `method` 3 with the exit rate and noise bands.
- **Offline app**: `/sw.js` installs this build's files from `/asset-manifest.json` (fonts as used), serves them cache-first, the page network-first; `/api/` is never cached.

## Boundaries and contracts

- Wire record `{type, id, data, updatedAt, deleted, seq?}`; `data.id == id`; ≤ 1 MB data; types `account category transaction recurring goal debt income lifeEvent scenario settings`.
- Every `/api/*` except `/api/health` needs `Authorization: Bearer <kv access.token>`, except requests made on this computer by this server's own page (`from_this_machine`: loopback, no proxy headers, loopback `Host`, same-origin). Never put a proxy on this computer in front of the server without `LEDGER_TRUST_LOCAL=0` (a proxied remote caller would look local). Investment writes also need `X-Ledger-Device`.
- Routes: `GET /api/health`; `GET|POST /api/records`; `GET /api/export`; `POST /api/diagnostics`; `POST /api/lea` {text, context, attachments?} → 202 job; `POST /api/lea/audio?context=` (audio/*, ≤ 25 MB; 422 too short or nothing heard; 503 no Whisper); `GET /api/lea?limit=`; `GET /api/lea/:id`; `POST /api/lea/:id/retry`; `POST /api/lea/reset`; `POST /api/lea/tool/apply`, `GET /api/lea/tool/show` (loopback, `X-Lea-Key`); `GET /api/plaid`; `POST /api/plaid/link` {item?, statements?}; `POST /api/plaid/link/:token/complete`; `POST /api/plaid/sync`; `DELETE /api/plaid/items/:id`; `POST /api/categorize/resuggest`; `GET /api/investments`, `/scores`, `/history/:symbol`, `/connect/status`; `POST /api/investments/connect|connect/cancel|connect/complete|disconnect|settings|positions/refresh|positions/bet|research|research/cutover|orders/preview|orders/confirm`; `GET /api/investments/oauth/callback` (loopback). Response bodies and messages are the Node server's.
- Data folder (`LEDGER_DATA`): `ledger.db`, `investments.sqlite`, `plaid.env` (0600), `plaid.key`, `robinhood-oauth.enc(.key)`, `statements/`, `lea-attachments/`, `last-voice.m4a`, `models/ggml-large-v3-turbo.bin`. All opened as they are; nothing is migrated; optional `research-companies.json` (`investments/companies.rs`).

### System programs (no standard-library equivalent), called with `std::process::Command`

| Program | Where | For |
| --- | --- | --- |
| `curl` | `plaid.rs` (`curl`, `plaid_fetch`, `plaid_download`) | Plaid API over HTTPS (keys in the request body on stdin, never on the command line). |
| `curl` | `investments/broker.rs` (`curl_http`) | Robinhood OAuth metadata, registration, tokens, and the MCP endpoint (HTTPS). |
| `curl` | `investments/since.rs` (`fetch_fred`), `investments/holdings.rs` (`load_spyg_holdings`) | FRED 10-year yield CSV; State Street SPYG holdings workbook. |
| `unzip` | `investments/holdings.rs` (`read_xlsx`) | Opening the `.xlsx` (a zip) to read its sheet XML. |
| `pdftotext` (poppler) | `statements.rs` (`pdf_text`) | Bank statement PDF text (the Node server used macOS PDFKit through `osascript`). |
| `ffmpeg`, `whisper-cli` | `transcribe.rs` | Voice requests: decode to 16 kHz WAV, then Whisper (`LEDGER_WHISPER_MODEL`). |
| `t3` | `lea.rs` (`t3_runner`, path `T3_CLI`) | LEA's conversation in T3 Code (`thread start|send --wait --json`). |
| `google-chrome` | `investments/mod.rs` (`open_browser`) | "Chrome on this computer" for Robinhood sign-in. |
| `npm`, `tsc` (`node`) | `build.rs` | Installing the pinned TypeScript compiler once (`npm ci`) and compiling the web app. Node also runs the web core tests. |
| `codex` (`LEDGER_CODEX_BINARY`) | `investments/prompts.rs` (`run_public_research`, `research_cli`) | GPT research: `codex exec` with web search, an output schema, no tools or user configuration; prompt on stdin. |
| `curl` | `investments/claude.rs` (`CurlTransport`) | Claude research: the Messages API on the local proxy (`LEDGER_CLAUDE_BASE_URL`, key from `LEDGER_CLAUDE_KEY_FILE` written to a private curl config file, never on the command line), streamed. |
| `curl` | `investments/stockanalysis.rs` (`fetch_forecast`), `investments/federal.rs` (`curl_json`) | Stock Analysis forecast pages; the Federal Register API. |

## Change recipes

- **A screen or component**: edit `web/src/...` as before (TSX, hooks); run `npx tsc -p web --noEmit`, then `cargo build --release`. Library pieces live in `web/src/lib/` (no npm packages at run time).
- **A stylesheet**: edit the `.css`; the importing module imports `./x.css.js` (the build makes it). Keep import order: it is the cascade.
- **A new record field**: add it to the web core (`web/src/core/models.ts`), to `SCHEMA` in `src/lea.rs` (and `src/lea/rules.txt` if LEA should know how to use it), map it in `src/legacy.rs` if imported; tests in `web/tests/core` and `src/lea/tests.rs`.
- **What LEA may do**: `src/lea/execution.txt`, `src/lea/rules.txt`, `SCHEMA` in `src/lea.rs`; `instructions_version` changes and the running conversation is told on its next request.
- **A route**: `src/server.rs` `run()` (or `plaid::route`, `investments::route`); tests beside it.
- **A system program**: call it with `std::process::Command` (see `lea::run_command` for a timeout and stdin), never on secrets in arguments, and add it to the table above.
- **A research prompt or schema**: `investments/prompt_text.rs` / `prompts.rs` (GPT) or `prompts/claude-*.txt` / `claude_prompts.rs` (Claude). The provenance prompt hashes change with the text: update the hashes in the `prompt_hashes_match_the_original` tests on purpose, and record new scenario fixtures only from a reference run (the fixtures pin today's behavior).
- **Research behavior**: `pipeline.rs` / `cutover.rs` and the module that owns the rule; run `cargo test --release tests_pipeline` (the store after each step must still match the recorded runs).
- **A test fixture or expected value**: keep inputs invented (sample tickers such as ACME, round amounts, made-up banks and people); get expected values by running the original implementation on the same inputs, as for the existing fixtures; then `cargo test --release` (the confidentiality check runs with it).
- **A confidential term**: `cargo run --release -- confidential-hash [--case] "term"` and add the line to `checks/confidential-terms.txt` only when the term is hard to guess (a full name, an account or project ID); a ticker, amount, card's last digits, bank, employer or place goes in the private list (`~/.config/ledger/confidential-terms.txt` or `CONFIDENTIAL_TERMS_FILE`), since its hash could be reversed.

## Invariants and gotchas

- The data is the old server's, unchanged: same tables, same JSON (key order and number text included), same tokens and keys. Switching a server over to this build needs no migration (README, "Running it as a service").
- The web core (`web/src/core`) is the only implementation of the money math; the server never computes budgets or projections. The numbers are therefore the old app's by construction; the core tests pin them, including the Swift-era checksums.
- Floating point: `powf`/`sqrt` match V8, `exp`/`expm1`/`log1p` do not, so `jsmath.rs` has V8's versions. Use them in ported code that feeds stored or served values.
- `regex.rs` patterns are JavaScript's; write them as the Node code did. `Regex::of` panics on an invalid literal (they are all in source).
- Research reviews run on threads and share `investments.sqlite` through `store.rs`: write a review's results in one `store.transaction` (other threads wait), never hold a `Mutex` guard across a call that locks it again (an `if let … = m.lock()` keeps the guard for the whole block). Keys written as companies finish (`quotes`, `reports`, a run's `attempts`) follow completion order, as in the original.
- `InvestmentError::kind` carries what the original's error classes meant (`ResearchValidationError`, `ResearchExecutionError.retryable`, `ResearchWindowError`, `LaneClosedError`, `ClaudeCallError.failure`, `ClaudeRejection`); the retry and fallback rules read it.
- Never run tests or a second server against the live data folder: copy it (`sqlite3 … ".backup …"`) and point `LEDGER_DATA` at the copy; leave `plaid.env` and `robinhood-oauth.enc` out of copies (production Plaid keys, live broker tokens: a refresh from a copy would rotate the live refresh token).
- Headless Chrome on Linux needs `--password-store=basic`, or every page load waits on the desktop keyring.
- The repository is public: no real names, holdings, balances, account masks, institutions tied to the owner, hosts, paths or IDs in code, docs, prompts or fixtures. `cargo test --release confidential` enforces the listed terms; `LICENSE` is the only exemption.
- Times shown to the user are America/New_York; stored times are UTC ISO strings, as before.

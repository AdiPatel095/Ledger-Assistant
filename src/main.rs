//! Ledger: the budget, the plan and LEA. One program: the sync server, LEA's tool, and the web app built in.
//!
//!   ledger                 serve (PORT, default 4790; data in LEDGER_DATA)
//!   ledger lea-tool …      the command LEA's model runs to read and change records (see `lea::tool_main`)
//!   ledger import-legacy   the old LedgerAutomated plan into the records (see `legacy`)
//!   ledger confidential-hash [--case] TERM   a line for `checks/confidential-terms.txt` (see `checks`)

pub mod categorizer;
pub mod checks;
pub mod crypto;
pub mod db;
pub mod http;
pub mod investments;
pub mod jsmath;
pub mod json;
pub mod lea;
pub mod legacy;
pub mod plaid;
pub mod regex;
pub mod server;
pub mod statements;
pub mod suggest;
pub mod transcribe;
pub mod util;
pub mod web;

use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::Arc;

pub const DEFAULT_PORT: u16 = 4790;

/// Where the data lives: `LEDGER_DATA`, else `~/.local/share/Ledger`.
pub fn data_dir() -> PathBuf {
    std::env::var_os("LEDGER_DATA").map(PathBuf::from).unwrap_or_else(|| util::home().join(".local/share/Ledger"))
}

fn env_flag_off(name: &str) -> bool { std::env::var(name).is_ok_and(|v| v == "0") }

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("lea-tool") => std::process::exit(lea::tool_main(&args[1..])),
        Some("import-legacy") => std::process::exit(legacy::import_main(&args[1..])),
        Some("confidential-hash") => std::process::exit(checks::hash_main(&args[1..])),
        Some("--help") | Some("help") => {
            println!("ledger                 serve (PORT, default 4790; data in LEDGER_DATA)\nledger lea-tool …      LEA's record tool\nledger import-legacy [old ledger.db] [--force]\nledger confidential-hash [--case] TERM   the line that adds TERM to checks/confidential-terms.txt");
            return;
        }
        _ => {}
    }
    let data = data_dir();
    let db = db::Db::open(&data.join("ledger.db")).unwrap_or_else(|e| { eprintln!("Can't open {}: {e}", data.join("ledger.db").display()); std::process::exit(1) });
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_PORT);
    let host = std::env::var("HOST").unwrap_or_else(|_| "0.0.0.0".into());
    let lea = lea::Lea::new(db.clone(), lea::t3_runner(), Some(lea::tool_command(port)));
    let log: Arc<dyn Fn(&str) + Send + Sync> = Arc::new(|m: &str| println!("{m}"));
    let categorize = lea.clone();
    let batch: suggest::Batch = Arc::new(move |txs: &[json::Value], cats: &[(String, String, Option<String>)]| categorize.categorize(txs, cats).map_err(|e| e.0));
    let suggester = suggest::Suggester::new(db.clone(), Some(batch), log.clone());
    suggester.retrain();
    let (config_file, key_file, statements_dir) = plaid::paths(&data);
    let plaid = plaid::Plaid::new(db.clone(), plaid::Options {
        config_file, key_file, statements_dir: Some(statements_dir), fetcher: None, download: None, read_pdf: None,
        suggester: Some(suggester.clone()), log: log.clone(),
    });
    if plaid.configured() {
        let every = std::env::var("LEDGER_SYNC_HOURS").ok().and_then(|h| h.parse::<f64>().ok()).unwrap_or(6.0);
        let p = plaid.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(60));
            loop {
                p.sync();
                std::thread::sleep(std::time::Duration::from_secs_f64((every * 3600.0).max(60.0)));
            }
        });
    }
    investments::companies::load(&data);
    let follow_db = db.clone();
    let investments = investments::Investments::new(
        investments::store::Store::open(&data.join("investments.sqlite")).unwrap_or_else(|e| { eprintln!("Can't open investments.sqlite: {e}"); std::process::exit(1) }),
        investments::broker::Robinhood::new(investments::broker::Vault::open(&data.join("robinhood-oauth.enc")), investments::broker::curl_http()),
        Some(Box::new(move |p: &json::Value| { investments::follow_brokerage(&follow_db, "robinhood", Some(p)); })),
        investments::research::Options::from_env(),
    );
    investments::follow_brokerage(&db, "robinhood", investments.portfolio().as_ref());
    {
        let inv = investments.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(60));
            inv.tick();
        });
    }
    let services = Arc::new(server::Services {
        db: db.clone(),
        lea,
        speech: Arc::new(|audio: &[u8], vocabulary: &[String]| transcribe::transcribe(audio, vocabulary)),
        plaid: Some(plaid),
        suggester: Some(suggester),
        investments: Some(investments.clone()),
        web_root: std::env::var_os("LEDGER_WEB").map(PathBuf::from),
        trust_local: !env_flag_off("LEDGER_TRUST_LOCAL"),
        data_dir: data.clone(),
        log_requests: !env_flag_off("LEDGER_LOG_REQUESTS"),
    });
    let listener = TcpListener::bind((host.as_str(), port)).unwrap_or_else(|e| { eprintln!("Can't listen on {host}:{port}: {e}"); std::process::exit(1) });
    println!("Ledger server listening on http://{host}:{port} (data: {})", data.display());
    http::serve(listener, server::handler(services));
}

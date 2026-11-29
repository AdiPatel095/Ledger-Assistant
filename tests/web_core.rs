//! The web app's core tests (TypeScript, in web/tests/core): compiled with the pinned `tsc` and run with Node's
//! built-in test runner, so `cargo test` covers them too.

use std::path::PathBuf;
use std::process::Command;

#[test]
fn web_core_tests_pass() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let web = root.join("web");
    let out = root.join("target").join("web-test");
    let _ = std::fs::remove_dir_all(&out);
    let tsc = web.join("node_modules/.bin/tsc");
    assert!(tsc.exists(), "run `npm ci` in web/ (cargo build does it once)");
    let compiled = Command::new(&tsc).args(["-p", "tsconfig.test.json", "--outDir"]).arg(&out).current_dir(&web).output().expect("tsc");
    assert!(compiled.status.success(), "{}", String::from_utf8_lossy(&compiled.stdout));
    copy_dir(&web.join("tests/core/Fixtures"), &out.join("tests/core/Fixtures"));
    let mut files: Vec<PathBuf> = std::fs::read_dir(out.join("tests/core")).unwrap().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "js") && p.to_string_lossy().ends_with(".test.js")).collect();
    files.sort();
    let run = Command::new("node").arg("--test").args(&files).output().expect("node");
    let text = String::from_utf8_lossy(&run.stdout);
    println!("{}", text.lines().filter(|l| l.starts_with("ℹ")).collect::<Vec<_>>().join("\n"));
    assert!(run.status.success(), "{text}");
}

fn copy_dir(from: &std::path::Path, to: &std::path::Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() { copy_dir(&p, &to.join(e.file_name())); } else { std::fs::copy(&p, to.join(e.file_name())).unwrap(); }
    }
}

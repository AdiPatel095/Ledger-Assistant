//! Speech to text with whisper.cpp (`whisper-cli`) and the large-v3-turbo model, after `ffmpeg` turns the
//! recording into 16 kHz mono WAV. Both are system programs, run with `std::process::Command`.

use std::path::PathBuf;
use std::time::Duration;

use crate::lea::run_command;
use crate::util;

#[derive(Debug)]
pub struct TranscribeError(pub String);

pub type Transcriber = std::sync::Arc<dyn Fn(&[u8], &[String]) -> Result<String, TranscribeError> + Send + Sync>;

pub fn model() -> PathBuf {
    std::env::var_os("LEDGER_WHISPER_MODEL").map(PathBuf::from)
        .unwrap_or_else(|| crate::data_dir().join("models").join("ggml-large-v3-turbo.bin"))
}

/// A program by name: the Homebrew or local copy when there is one, else whatever PATH finds.
fn bin(name: &str) -> String {
    for dir in ["/opt/homebrew/bin", "/usr/local/bin"] {
        let p = format!("{dir}/{name}");
        if std::path::Path::new(&p).exists() { return p; }
    }
    name.to_string()
}

fn run(cmd: &str, args: &[&str], timeout: u64) -> Result<String, TranscribeError> {
    let short = cmd.rsplit('/').next().unwrap_or(cmd).to_string();
    match run_command(cmd, args, &[], Duration::from_secs(timeout), &[]) {
        Ok((true, out, _)) => Ok(out),
        Ok((false, _, err)) => {
            let lines: Vec<&str> = err.trim().lines().collect();
            let tail = lines[lines.len().saturating_sub(2)..].join(" ");
            Err(TranscribeError(format!("{short}: {}", tail.chars().take(300).collect::<String>())))
        }
        Err(e) => Err(TranscribeError(format!("{short}: {e}"))),
    }
}

/// Whisper's usual output on silence or noise.
fn hallucination(text: &str) -> bool {
    let t = text.to_lowercase();
    (t.starts_with('[') && t.ends_with(']')) || (t.starts_with('(') && t.ends_with(')'))
        || ["thank you", "thank you.", "thanks for watching", "thanks for watching!", "you", "bye", "bye.", "."].contains(&t.as_str())
}

pub fn clean_transcript(stdout: &str) -> String {
    let joined = stdout.split('\n').map(|l| {
        let l = if l.starts_with('[') { l.find(']').map(|i| l[i + 1..].trim_start()).unwrap_or(l) } else { l };
        l.trim()
    }).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" ");
    let text = joined.split_whitespace().collect::<Vec<_>>().join(" ");
    if hallucination(&text) { String::new() } else { text }
}

/// Transcribes recorded audio (any format ffmpeg reads). `vocabulary` leans Whisper toward the user's own
/// category, account and payee names.
pub fn transcribe(audio: &[u8], vocabulary: &[String]) -> Result<String, TranscribeError> {
    let model = model();
    if !model.exists() { return Err(TranscribeError("The Whisper model is missing on the Mac.".into())); }
    let dir = std::env::temp_dir().join(format!("ledger-voice-{}", util::uuid()));
    std::fs::create_dir_all(&dir).map_err(|e| TranscribeError(e.to_string()))?;
    let result = (|| {
        let input = dir.join("in.audio");
        let wav = dir.join("in.wav");
        std::fs::write(&input, audio).map_err(|e| TranscribeError(e.to_string()))?;
        run(&bin("ffmpeg"), &["-hide_banner", "-loglevel", "error", "-i", &input.display().to_string(), "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", &wav.display().to_string()], 60)?;
        let mut names: Vec<&str> = Vec::new();
        for v in vocabulary { if !names.contains(&v.as_str()) { names.push(v); } }
        let prompt = if vocabulary.is_empty() { "Budget request with dollar amounts and dates.".to_string() } else {
            format!("Budget request. Names: {}.", names.iter().take(60).copied().collect::<Vec<_>>().join(", "))
        };
        let out = run(&bin("whisper-cli"), &["-m", &model.display().to_string(), "-f", &wav.display().to_string(), "-l", "en", "-nt", "-np", "-t", "8", "--prompt", &prompt], 120)?;
        Ok(clean_transcript(&out))
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_silence_and_timestamps() {
        assert_eq!(clean_transcript("[00:00:00.000 --> 00:00:02.000]  Spent 40 dollars\n  on groceries  \n"), "Spent 40 dollars on groceries");
        assert_eq!(clean_transcript(" [BLANK_AUDIO]\n"), "");
        assert_eq!(clean_transcript("Thank you.\n"), "");
        assert_eq!(clean_transcript("you"), "");
    }
}

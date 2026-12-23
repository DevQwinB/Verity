//! `verity-prover execute --input <file>` runs the guest in the executor, without proving.
//!
//! Exit codes other tools rely on: 0 success, 1 host or infrastructure failure, 64 usage error.

use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::{Context, Result};
use clap::{error::ErrorKind, Parser, Subcommand};
use risc0_zkvm::{default_executor, sha::Digest, ExecutorEnv};
use verity_prover_core::canonical::canonical_output_json;
use verity_prover_core::journal::decode_journal;
use verity_prover_core::valuation::evaluate;
use verity_prover_methods::{VALUATION_ELF, VALUATION_ID};

const EXIT_USAGE: u8 = 64;

#[derive(Parser)]
#[command(name = "verity-prover", version)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Run the guest without proving and print the image ID, journal and cycles as JSON.
    Execute {
        #[arg(long)]
        input: PathBuf,
    },
    /// Print the guest image ID as 64 lowercase hex characters.
    ImageId,
}

fn main() -> ExitCode {
    let cli = match Cli::try_parse() {
        Ok(cli) => cli,
        Err(err) => {
            let _ = err.print();
            return match err.kind() {
                ErrorKind::DisplayHelp | ErrorKind::DisplayVersion => ExitCode::SUCCESS,
                _ => ExitCode::from(EXIT_USAGE),
            };
        }
    };
    match cli.command {
        Command::Execute { input } => match execute(&input) {
            Ok(json) => {
                println!("{json}");
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("error: {}", format!("{err:#}").replace('\n', " "));
                ExitCode::FAILURE
            }
        },
        Command::ImageId => {
            println!("{}", image_id());
            ExitCode::SUCCESS
        }
    }
}

/// The guest image ID as 64 lowercase hex characters. This is the same value
/// `execute` reports in its `image_id` field, derived from the one source,
/// `VALUATION_ID`, so the two commands can never disagree.
fn image_id() -> String {
    hex::encode(Digest::from(VALUATION_ID))
}

fn execute(path: &PathBuf) -> Result<String> {
    let input =
        std::fs::read(path).with_context(|| format!("cannot read input {}", path.display()))?;
    let env = ExecutorEnv::builder().write_slice(&input).build()?;
    let session = default_executor().execute(env, VALUATION_ELF)?;
    let journal = session.journal.bytes.clone();
    let decoded = decode_journal(&journal)?;

    // The journal carries only hashes, so the readable output is recomputed here
    // with the same core code. Never print it next to a journal it does not match.
    let (expected_journal, result) = evaluate(&input);
    anyhow::ensure!(
        journal == expected_journal,
        "the guest's journal does not match the native valuation"
    );
    // An input that yields no output is still a success: "output" is null,
    // "output_hash" is all zeros and "no_output_reason" says why.
    let mut report = serde_json::json!({
        "image_id": image_id(),
        "journal": hex::encode(&journal),
        "cycles": session.cycles(),
        "input_hash": hex::encode(decoded.input_hash),
        "output_hash": hex::encode(decoded.output_hash),
        "output": result.as_ref().ok().map(canonical_output_json),
    });
    if let Err(reason) = result {
        report["no_output_reason"] = reason.to_string().into();
    }
    Ok(report.to_string())
}

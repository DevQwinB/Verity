//! `verity-prover execute --input <file>` runs the guest in the executor, without proving.
//!
//! Exit codes other tools rely on: 0 success, 1 host or infrastructure failure, 64 usage error.

use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::{Context, Result};
use clap::{error::ErrorKind, Parser, Subcommand};
use risc0_zkvm::{default_executor, sha::Digest, ExecutorEnv};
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
    let Command::Execute { input } = cli.command;
    match execute(&input) {
        Ok(json) => {
            println!("{json}");
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("error: {}", format!("{err:#}").replace('\n', " "));
            ExitCode::FAILURE
        }
    }
}

fn execute(path: &PathBuf) -> Result<String> {
    let input =
        std::fs::read(path).with_context(|| format!("cannot read input {}", path.display()))?;
    let env = ExecutorEnv::builder().write_slice(&input).build()?;
    let session = default_executor().execute(env, VALUATION_ELF)?;
    Ok(serde_json::json!({
        "image_id": hex::encode(Digest::from(VALUATION_ID)),
        "journal": hex::encode(&session.journal.bytes),
        "cycles": session.cycles(),
    })
    .to_string())
}

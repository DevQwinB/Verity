mod prove;

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use risc0_zkvm::{default_executor, ExecutorEnv};
use verity_prover_core::canonical::canonical_output_json;
use verity_prover_core::image_id_hex;
use verity_prover_core::journal::decode_journal;
use verity_prover_core::valuation::evaluate;
use verity_prover_methods::{VALUATION_ELF, VALUATION_ID};

/// Verity RISC Zero prover CLI.
#[derive(Parser)]
#[command(name = "verity-prover", version, about)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Execute the guest on an input file (no proof) and print one JSON object:
    /// {"image_id": "<hex>", "journal": "<hex>", "cycles": <n>,
    /// "input_hash": "<hex>", "output_hash": "<hex>", "output": "<canonical JSON>"}.
    /// An input that yields no output is still a success: "output" is null,
    /// "output_hash" is all zeros and "no_output_reason" says why.
    Execute {
        /// Path to the input artifact; its raw bytes are fed to the guest.
        #[arg(long)]
        input: PathBuf,
    },
    /// Prove the guest on an input file and write a Groth16 proof file. Needs an
    /// x86_64 host with Docker, and takes minutes.
    Prove {
        /// Path to the input artifact; its raw bytes are fed to the guest.
        #[arg(long)]
        input: PathBuf,
        /// Where to write the proof (JSON, format verity.proof.v1).
        #[arg(long)]
        out: PathBuf,
        /// For tests: accept RISC0_DEV_MODE and write a fake proof, labelled
        /// "dev_mode": true.
        #[arg(long)]
        allow_dev_mode: bool,
    },
    /// Print the 64-character lowercase hex image ID of the embedded guest, and
    /// nothing else.
    ImageId,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let result = match cli.command {
        Command::ImageId => run_image_id(),
        Command::Execute { input } => run_execute(&input),
        Command::Prove {
            input,
            out,
            allow_dev_mode,
        } => prove::run(&input, &out, allow_dev_mode),
    };

    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("error: {err:#}");
            // 1 = host or infrastructure failure (clap already uses 2/64 for
            // usage errors before we get here).
            ExitCode::from(1)
        }
    }
}

fn run_image_id() -> anyhow::Result<()> {
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{}", image_id_hex(VALUATION_ID))?;
    Ok(())
}

fn read_input(input: &Path) -> anyhow::Result<Vec<u8>> {
    std::fs::read(input).map_err(|e| anyhow::anyhow!("cannot read input {}: {e}", input.display()))
}

/// The guest's environment. Shared by `execute` and `prove`, so both run the guest
/// on exactly the same bytes.
fn executor_env(bytes: &[u8]) -> anyhow::Result<ExecutorEnv<'_>> {
    ExecutorEnv::builder().stdin(bytes).build()
}

fn run_execute(input: &Path) -> anyhow::Result<()> {
    let bytes = read_input(input)?;
    let env = executor_env(&bytes)?;

    // NOTE (version-sensitive): the executor / session-info API has changed
    // across risc0 releases. Confirm `default_executor().execute`, the journal
    // accessor (`session.journal.bytes`) and the cycle count (`session.cycles()`)
    // against the version pinned in prover/Cargo.toml.
    let session = default_executor().execute(env, VALUATION_ELF)?;
    let cycles = session.cycles();
    let journal = session.journal.bytes;
    let decoded = decode_journal(&journal)?;

    // The journal carries only hashes, so the readable output is recomputed here
    // with the same core code. Never print it next to a journal it does not match.
    let (expected_journal, result) = evaluate(&bytes);
    anyhow::ensure!(
        journal == expected_journal,
        "the guest's journal does not match the native valuation"
    );

    let mut printed = serde_json::json!({
        "image_id": image_id_hex(VALUATION_ID),
        "journal": hex::encode(&journal),
        "cycles": cycles,
        "input_hash": hex::encode(decoded.input_hash),
        "output_hash": hex::encode(decoded.output_hash),
        "output": result.as_ref().ok().map(canonical_output_json),
    });
    if let Err(reason) = result {
        printed["no_output_reason"] = reason.to_string().into();
    }
    println!("{printed}");
    Ok(())
}

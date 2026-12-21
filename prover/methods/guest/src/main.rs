use std::io::Read;

use risc0_zkvm::guest::env;
use verity_prover_core::canonical::output_hash;
use verity_prover_core::journal::encode_journal;
use verity_prover_core::sha256;
use verity_prover_core::valuation::{parse_input, value};

/// Guest: hash the raw input artifact, value it and commit the 68-byte journal.
/// All logic lives in `prover/core`, where it is unit-tested outside the zkVM.
fn main() {
    let mut input = Vec::new();
    env::stdin()
        .read_to_end(&mut input)
        .expect("failed to read guest input");

    // Hash the bytes exactly as received, before any parsing: this is what binds
    // the proof to the `input_hash` the agent committed on-chain.
    let input_hash = sha256(&input);
    let output = value(&parse_input(&input).expect("invalid valuation input"));

    env::commit_slice(&encode_journal(input_hash, output_hash(&output)));
}

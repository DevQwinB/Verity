//! Integration tests for the `execute` command (issue #523). They run the zkVM
//! executor, so they need the RISC Zero toolchain (`rzup install`).

use std::path::Path;
use std::process::Command;

use serde_json::Value;
use verity_prover_core::canonical::{canonical_output_json, output_hash};
use verity_prover_core::journal::{decode_journal, encode_journal};
use verity_prover_core::sha256;
use verity_prover_core::valuation::{parse_input, value};

/// 200 trades close to the NAV.
const CALM_MARKET: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/calm_market.json"
);

fn execute(input: &Path) -> Value {
    let out = Command::new(env!("CARGO_BIN_EXE_verity-prover"))
        .arg("execute")
        .arg("--input")
        .arg(input)
        .output()
        .expect("run execute");
    assert!(
        out.status.success(),
        "execute failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).expect("execute must print JSON")
}

#[test]
fn guest_output_matches_the_native_valuation() {
    let bytes = std::fs::read(CALM_MARKET).unwrap();
    let native = value(&parse_input(&bytes).unwrap());

    let printed = execute(Path::new(CALM_MARKET));
    println!("cycles for a 200-trade input: {}", printed["cycles"]);

    let journal = hex::decode(printed["journal"].as_str().unwrap()).unwrap();
    let journal = decode_journal(&journal).unwrap();
    assert_eq!(journal.input_hash, sha256(&bytes));
    assert_eq!(journal.output_hash, output_hash(&native));

    assert_eq!(printed["input_hash"], hex::encode(sha256(&bytes)));
    assert_eq!(printed["output_hash"], hex::encode(output_hash(&native)));
    assert_eq!(printed["output"], canonical_output_json(&native));
}

/// The input is hashed as received: a trailing newline changes `input_hash` but
/// not the valuation.
#[test]
fn guest_hashes_the_raw_bytes() {
    let mut bytes = std::fs::read(CALM_MARKET).unwrap();
    let native = value(&parse_input(&bytes).unwrap());
    bytes.push(b'\n');
    let file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(file.path(), &bytes).unwrap();

    let printed = execute(file.path());
    let expected = encode_journal(sha256(&bytes), output_hash(&native));
    assert_eq!(printed["journal"], hex::encode(expected));
}

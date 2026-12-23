//! Reads the raw input bytes and commits their sha256, with no serde framing.

use risc0_zkvm::guest::env;
use sha2::{Digest, Sha256};
use std::io::Read;

fn main() {
    let mut input = Vec::new();
    env::stdin()
        .read_to_end(&mut input)
        .expect("reading guest input");
    env::commit_slice(&Sha256::digest(&input));
}

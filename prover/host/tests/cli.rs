use std::process::Command;

use sha2::{Digest, Sha256};

fn prover(args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_verity-prover"))
        .args(args)
        .env("RISC0_DEV_MODE", "0")
        .output()
        .expect("running verity-prover")
}

#[test]
fn journal_is_the_sha256_of_the_input_file() {
    let path = std::env::temp_dir().join(format!("verity-prover-{}.json", std::process::id()));
    std::fs::write(&path, b"{\"hello\":1}\n").unwrap();
    let out = prover(&["execute", "--input", path.to_str().unwrap()]);
    std::fs::remove_file(&path).unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8(out.stdout).unwrap();
    let journal = hex::encode(Sha256::digest(b"{\"hello\":1}\n"));
    assert!(
        stdout.contains(&format!("\"journal\":\"{journal}\"")),
        "{stdout}"
    );
}

#[test]
fn exit_codes_tell_usage_from_failure() {
    let missing = prover(&["execute", "--input", "/nonexistent/verity-input"]);
    assert_eq!(missing.status.code(), Some(1));
    assert_eq!(String::from_utf8_lossy(&missing.stderr).lines().count(), 1);
    assert_eq!(prover(&["execute", "--bogus"]).status.code(), Some(64));
}

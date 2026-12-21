//! Integration tests for the `image-id` command (issue #518).
//!
//! `image_id_matches_execute` runs the zkVM executor, so it needs the RISC Zero
//! toolchain installed (`rzup install`).

use std::process::Command;

const BIN: &str = env!("CARGO_BIN_EXE_verity-prover");

#[test]
fn image_id_prints_one_64_char_lowercase_hex_line() {
    let out = Command::new(BIN)
        .arg("image-id")
        .output()
        .expect("run image-id");

    assert!(out.status.success(), "image-id should exit 0");
    assert!(
        out.stderr.is_empty(),
        "image-id should print nothing to stderr"
    );

    let stdout = String::from_utf8(out.stdout).expect("utf-8 stdout");
    let lines: Vec<&str> = stdout.lines().collect();
    assert_eq!(lines.len(), 1, "exactly one line, got {lines:?}");

    let id = lines[0];
    assert_eq!(id.len(), 64, "image ID must be 64 hex chars");
    assert!(
        id.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')),
        "image ID must be lowercase hex, got {id}"
    );
}

#[test]
fn image_id_matches_execute() {
    let id = {
        let out = Command::new(BIN)
            .arg("image-id")
            .output()
            .expect("run image-id");
        assert!(out.status.success());
        String::from_utf8(out.stdout).unwrap().trim().to_string()
    };

    let out = Command::new(BIN)
        .arg("execute")
        .arg("--input")
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/calm_market.json"
        ))
        .output()
        .expect("run execute");
    assert!(
        out.status.success(),
        "execute failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );

    let value: serde_json::Value =
        serde_json::from_slice(&out.stdout).expect("execute must print JSON");
    let execute_id = value["image_id"].as_str().expect("image_id field");

    assert_eq!(
        execute_id, id,
        "image-id output must equal execute's image_id field"
    );
}

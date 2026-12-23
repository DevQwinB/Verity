//! Tests for the `verity-prover image-id` subcommand (issue #518).

use std::process::Command;

fn prover(args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_verity-prover"))
        .args(args)
        .output()
        .expect("running verity-prover")
}

#[test]
fn image_id_is_sixty_four_lowercase_hex_on_one_line() {
    let out = prover(&["image-id"]);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8(out.stdout).unwrap();
    let lines: Vec<&str> = stdout.lines().collect();
    assert_eq!(lines.len(), 1, "expected one line, got {stdout:?}");

    let id = lines[0];
    assert_eq!(id.len(), 64, "image id was {} chars: {id}", id.len());
    assert!(
        id.chars()
            .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)),
        "image id is not lowercase hex: {id}"
    );
}

#[test]
fn image_id_is_deterministic() {
    assert_eq!(prover(&["image-id"]).stdout, prover(&["image-id"]).stdout);
}

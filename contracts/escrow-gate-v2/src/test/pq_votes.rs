//! ML-DSA-signed replay votes (#513), signed here with a real key by the
//! `ml-dsa` crate and verified by the host.

use super::*;
use crate::pq;
use ml_dsa::{MlDsa44, SigningKey};
use serde_json::{json, Value};
use soroban_sdk::{
    testutils::Events as _,
    xdr::{ContractEvent, ToXdr},
    Bytes, IntoVal,
};
use std::{format, string::String, vec::Vec};

const CLAIMED: [u8; 32] = [3; 32];
const OTHER: [u8; 32] = [9; 32];
const PASSPHRASE: &str = "Test SDF Network ; September 2015";

/// A re-executor's ML-DSA key pair.
struct Key(SigningKey<MlDsa44>);

impl Key {
    fn new(seed: u8) -> Self {
        Key(SigningKey::from_seed(&[seed; 32].into()))
    }

    fn public(&self, e: &Env) -> Bytes {
        Bytes::from_slice(e, &self.0.expanded_key().verifying_key().encode())
    }

    fn sign(&self, message: &BytesN<32>) -> Bytes {
        let signature = self
            .0
            .expanded_key()
            .sign_deterministic(&message.to_array(), &[])
            .unwrap();
        Bytes::from_slice(message.env(), &signature.encode())
    }

    fn sign_vote(&self, w: &World, id: u64, hash: [u8; 32], matched: bool) -> Bytes {
        self.sign(&message(&w.e, &w.client.address, id, hash, matched))
    }
}

/// The message of a vote on `gate`.
fn message(e: &Env, gate: &Address, id: u64, hash: [u8; 32], matched: bool) -> BytesN<32> {
    e.as_contract(gate, || {
        pq::vote_message(e, id, &BytesN::from_array(e, &hash), matched)
    })
}

/// A staked re-executor with `key` registered.
fn signer(w: &World, key: &Key) -> Address {
    let rex = Address::generate(&w.e);
    register_rex(w, &rex);
    w.client.register_pq_key(&rex, &key.public(&w.e));
    rex
}

fn events(w: &World) -> Vec<ContractEvent> {
    w.e.events().all().events().to_vec()
}

/// Everything a vote changes.
fn state(w: &World, rex: &Address, id: u64) -> String {
    format!(
        "{:?} {:?} {:?}",
        w.client.get_submission(&id),
        w.client.reexecutor_info(rex),
        w.client.is_pq_vote(&id, rex),
    )
}

/// The vote is refused and changes nothing. `None` is a trap in the host.
fn assert_refused(
    w: &World,
    rex: &Address,
    id: u64,
    (hash, matched): ([u8; 32], bool),
    signature: &Bytes,
    err: Option<Error>,
) {
    let before = state(w, rex, id);
    let res = w.client.try_attest_replay_signed(
        rex,
        &id,
        &BytesN::from_array(&w.e, &hash),
        &matched,
        signature,
    );
    assert_eq!(events(w), []);
    match err {
        Some(err) => assert_eq!(res, Err(Ok(err))),
        None => assert!(matches!(res, Err(Err(_))), "{res:?}"),
    }
    assert_eq!(state(w, rex, id), before);
}

#[test]
fn a_signed_vote_counts_like_a_plain_one_and_is_recorded_as_signed() {
    for (hash, matched) in [(CLAIMED, true), (OTHER, false)] {
        let e = Env::default();
        let w = setup(&e);
        let key = Key::new(1);
        let (signed, plain) = (signer(&w, &key), signer(&w, &key));
        // Two submissions by one agent, so that only their ids differ.
        let agent = Address::generate(&e);
        let ids = [submit_default(&w, &agent), submit_default(&w, &agent)];
        let output = BytesN::from_array(&e, &hash);

        w.client.attest_replay(&plain, &ids[0], &output, &matched);
        let plain_events = events(&w);
        let signature = key.sign_vote(&w, ids[1], hash, matched);
        w.client
            .attest_replay_signed(&signed, &ids[1], &output, &matched, &signature);
        let signed_events = events(&w);

        // ReplayAttested, then PqVoteVerified.
        assert_eq!(plain_events.len(), 1);
        use soroban_sdk::events::Event as _;
        assert_eq!(
            signed_events,
            [
                crate::events::ReplayAttested {
                    submission_id: ids[1],
                    reexecutor: signed.clone(),
                    output_hash: output,
                    matched,
                }
                .to_xdr(&e, &w.client.address),
                crate::events::PqVoteVerified {
                    submission_id: ids[1],
                    reexecutor: signed.clone(),
                }
                .to_xdr(&e, &w.client.address),
            ]
        );

        let tally = |id| {
            let s = w.client.get_submission(&id).unwrap();
            (
                s.match_votes,
                s.mismatch_votes,
                s.bonded_weight_matched,
                s.bonded_weight_mismatched,
            )
        };
        assert_eq!(tally(ids[1]), tally(ids[0]));
        assert_eq!(
            w.client.reexecutor_info(&signed).unwrap().open_attestations,
            1
        );
        assert!(w.client.is_pq_vote(&ids[1], &signed));
        assert!(!w.client.is_pq_vote(&ids[0], &plain));
    }
}

#[test]
fn a_signature_for_anything_but_this_vote_is_refused() {
    let e = Env::default();
    let w = setup(&e);
    let key = Key::new(1);
    let rex = signer(&w, &key);
    let agent = Address::generate(&e);
    let (id, other_id) = (submit_default(&w, &agent), submit_default(&w, &agent));
    let vote = (CLAIMED, true);

    let good = key.sign_vote(&w, id, CLAIMED, true);
    let mut flipped = good.clone();
    flipped.set(100, good.get(100).unwrap() ^ 1);
    let other_gate = message(&e, &setup(&e).client.address, id, CLAIMED, true);
    let network = e.ledger().network_id().to_array();
    e.ledger().set_network_id([8; 32]);
    let other_network = key.sign_vote(&w, id, CLAIMED, true);
    e.ledger().set_network_id(network);

    for (what, bad) in [
        ("submission", key.sign_vote(&w, other_id, CLAIMED, true)),
        ("direction", key.sign_vote(&w, id, CLAIMED, false)),
        ("output", key.sign_vote(&w, id, OTHER, true)),
        ("key", Key::new(2).sign_vote(&w, id, CLAIMED, true)),
        ("gate", key.sign(&other_gate)),
        ("network", other_network),
        ("bit", flipped),
        ("zeroes", Bytes::from_array(&e, &[0; pq::SIGNATURE_LEN])),
    ] {
        std::println!("another {what}");
        assert_refused(&w, &rex, id, vote, &bad, None);
    }
    for len in [0, 64, pq::SIGNATURE_LEN as u32 - 1] {
        let short = good.slice(0..len);
        assert_refused(&w, &rex, id, vote, &short, Some(Error::PqSignatureInvalid));
    }

    // The right one is still accepted.
    w.client
        .attest_replay_signed(&rex, &id, &BytesN::from_array(&e, &CLAIMED), &true, &good);
}

#[test]
fn a_signed_vote_needs_a_registered_key_and_follows_a_replaced_one() {
    let e = Env::default();
    let w = setup(&e);
    let (old, new) = (Key::new(1), Key::new(2));
    let rex = Address::generate(&e);
    register_rex(&w, &rex);
    let id = submit_default(&w, &Address::generate(&e));
    let vote = (CLAIMED, true);
    let [by_old, by_new] = [&old, &new].map(|k| k.sign_vote(&w, id, CLAIMED, true));

    assert_eq!(w.client.get_pq_key(&rex), None);
    assert_refused(&w, &rex, id, vote, &by_old, Some(Error::PqKeyMissing));

    let long = {
        let mut key = old.public(&e);
        key.push_back(0);
        key
    };
    for bad in [Bytes::new(&e), old.public(&e).slice(1..), long] {
        assert_eq!(
            w.client.try_register_pq_key(&rex, &bad),
            Err(Ok(Error::PqKeyMalformed))
        );
        assert_eq!(w.client.get_pq_key(&rex), None);
    }

    for key in [&old, &new] {
        w.client.register_pq_key(&rex, &key.public(&e));
        let stored: Bytes = w.client.get_pq_key(&rex).unwrap().into();
        assert_eq!(stored, key.public(&e));
    }
    assert_refused(&w, &rex, id, vote, &by_old, None);
    w.client
        .attest_replay_signed(&rex, &id, &BytesN::from_array(&e, &CLAIMED), &true, &by_new);
}

/// Each vote is validly signed, so only the rule can be what refuses it.
#[test]
fn every_rule_of_attest_replay_applies_to_a_signed_vote() {
    let e = Env::default();
    let w = setup(&e);
    let key = Key::new(1);
    let rex = signer(&w, &key);
    let agent = signer(&w, &key);
    let id = submit_default(&w, &agent);
    let refused = |rex: &Address, id: u64, (hash, matched): ([u8; 32], bool), err: Error| {
        let signature = key.sign_vote(&w, id, hash, matched);
        assert_refused(&w, rex, id, (hash, matched), &signature, Some(err));
        assert_eq!(
            w.client
                .try_attest_replay(rex, &id, &BytesN::from_array(&e, &hash), &matched),
            Err(Ok(err)),
            "attest_replay differs"
        );
    };
    let vote = (CLAIMED, true);

    let unstaked = Address::generate(&e);
    w.client.register_pq_key(&unstaked, &key.public(&e));
    refused(&unstaked, id, vote, Error::ReexecutorNotActive);
    refused(&rex, 99, vote, Error::SubmissionNotFound);
    refused(&agent, id, vote, Error::AgentCannotAttest);
    refused(&rex, id, (CLAIMED, false), Error::VoteContradictsHash);
    refused(&rex, id, (OTHER, true), Error::VoteContradictsHash);

    let allowlist = |on| {
        w.client.update_config(
            &w.admin,
            &ConfigRecord {
                reexecutor_allowlist: on,
                ..default_config()
            },
        )
    };
    allowlist(true);
    refused(&rex, id, vote, Error::ReexecutorNotApproved);
    allowlist(false);

    let hash = BytesN::from_array(&e, &CLAIMED);
    let signature = key.sign_vote(&w, id, CLAIMED, true);
    w.client
        .attest_replay_signed(&rex, &id, &hash, &true, &signature);
    refused(&rex, id, vote, Error::AlreadyAttested);

    let late = signer(&w, &key);
    e.ledger().set_timestamp(e.ledger().timestamp() + 3600);
    refused(&late, id, vote, Error::ChallengeWindowClosed);
}

#[test]
fn a_gate_that_requires_signed_votes_refuses_plain_ones() {
    let e = Env::default();
    assert!(!setup(&e).client.get_require_pq_votes());

    let e = Env::default();
    let w = setup_gate(&e, default_config(), 0, true);
    assert!(w.client.get_require_pq_votes());
    let key = Key::new(1);
    let id = submit_default(&w, &Address::generate(&e));
    let hash = BytesN::from_array(&e, &CLAIMED);

    for _ in 0..3 {
        let rex = signer(&w, &key);
        let before = state(&w, &rex, id);
        assert_eq!(
            w.client.try_attest_replay(&rex, &id, &hash, &true),
            Err(Ok(Error::PqVoteRequired))
        );
        assert_eq!(state(&w, &rex, id), before);
        let signature = key.sign_vote(&w, id, CLAIMED, true);
        w.client
            .attest_replay_signed(&rex, &id, &hash, &true, &signature);
    }
    // Signed votes make a consensus as plain ones do.
    assert_eq!(w.client.finalize(&id), Verdict::Verified);
}

/// The ML-DSA signature adds to the account's authorization.
#[test]
fn the_account_must_still_authorize() {
    let e = Env::default();
    let w = setup(&e);
    let key = Key::new(1);
    let rex = signer(&w, &key);
    let id = submit_default(&w, &Address::generate(&e));
    let hash = BytesN::from_array(&e, &CLAIMED);
    let signature = key.sign_vote(&w, id, CLAIMED, true);
    let (before, public) = (state(&w, &rex, id), w.client.get_pq_key(&rex));

    e.set_auths(&[]);
    assert!(w
        .client
        .try_attest_replay_signed(&rex, &id, &hash, &true, &signature)
        .is_err());
    assert!(w
        .client
        .try_register_pq_key(&rex, &Key::new(2).public(&e))
        .is_err());
    assert_eq!(state(&w, &rex, id), before);
    assert_eq!(w.client.get_pq_key(&rex), public);

    e.mock_all_auths();
    w.client
        .attest_replay_signed(&rex, &id, &hash, &true, &signature);
    assert_eq!(
        e.auths()[0].1.function,
        soroban_sdk::testutils::AuthorizedFunction::Contract((
            w.client.address.clone(),
            soroban_sdk::Symbol::new(&e, "attest_replay_signed"),
            (rex, id, hash, true, signature).into_val(&e),
        ))
    );
}

fn hex(bytes: &Bytes) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(value: &Value) -> Vec<u8> {
    let hex = value.as_str().unwrap();
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect()
}

/// Rebuilds `testdata/mldsa_vote_vector.json`, compares it with the committed
/// file, and has a gate at the vector's address accept the vote *from the file*.
/// `UPDATE_VECTORS=1` rewrites the file first.
#[test]
fn the_published_vector_is_current_and_verifies() {
    let e = Env::default();
    let w = setup(&e);
    let network_id = e
        .crypto()
        .sha256(&Bytes::from_slice(&e, PASSPHRASE.as_bytes()))
        .to_array();
    e.ledger().set_network_id(network_id);
    let gate = contract_address(&e, [0x5a; 32]);
    e.register_at(
        &gate,
        EscrowGateV2,
        (
            w.admin.clone(),
            w.token.address.clone(),
            default_config(),
            w.registry.address.clone(),
            0u32,
            true,
        ),
    );
    let w = World {
        client: EscrowGateV2Client::new(&e, &gate),
        ..w
    };
    // The second submission, so that the id is not all zeroes.
    let agent = Address::generate(&e);
    submit_default(&w, &agent);
    let id = submit_default(&w, &agent);
    assert_eq!(id, 1);

    let key = Key::new(0x42);
    let output_hash = BytesN::from_array(&e, &CLAIMED);
    let preimage = e.as_contract(&gate, || pq::vote_preimage(&e, id, &output_hash, true));
    assert_eq!(preimage.len(), 14 + 32 + 40 + 8 + 32 + 1);
    let message = message(&e, &gate, id, CLAIMED, true);
    let built = json!({
        "description": "One ML-DSA-44-signed EscrowGate v2 vote (#513). See README.md. The key is public: never use it.",
        "parameter_set": "ML-DSA-44",
        "variant": "pure, deterministic (rnd = 32 zero bytes)",
        "context": "",
        "seed": hex(&Bytes::from_array(&e, &[0x42; 32])),
        "public_key": hex(&key.public(&e)),
        "domain": "verity-vote-v1",
        "network_passphrase": PASSPHRASE,
        "network_id": hex(&Bytes::from_array(&e, &network_id)),
        "gate": format!("{}", gate.to_string()),
        "gate_xdr": hex(&gate.clone().to_xdr(&e)),
        "submission_id": id,
        "output_hash": hex(&Bytes::from_array(&e, &CLAIMED)),
        "matched": true,
        "preimage": hex(&preimage),
        "message": hex(&message.clone().into()),
        "signature": hex(&key.sign(&message)),
    });
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/testdata/mldsa_vote_vector.json"
    );
    if std::env::var_os("UPDATE_VECTORS").is_some() {
        let text = serde_json::to_string_pretty(&built).unwrap();
        std::fs::write(path, text + "\n").unwrap();
    }
    let file: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(file, built, "stale: rerun with UPDATE_VECTORS=1");

    let rex = Address::generate(&e);
    register_rex(&w, &rex);
    w.client
        .register_pq_key(&rex, &Bytes::from_slice(&e, &unhex(&file["public_key"])));
    w.client.attest_replay_signed(
        &rex,
        &file["submission_id"].as_u64().unwrap(),
        &BytesN::from_array(&e, &unhex(&file["output_hash"]).try_into().unwrap()),
        &file["matched"].as_bool().unwrap(),
        &Bytes::from_slice(&e, &unhex(&file["signature"])),
    );
    assert!(w.client.is_pq_vote(&id, &rex));
}

/// The contract address with this hash.
fn contract_address(e: &Env, hash: [u8; 32]) -> Address {
    use soroban_sdk::{xdr, TryFromVal};
    let address = xdr::ScAddress::Contract(xdr::ContractId(xdr::Hash(hash)));
    Address::try_from_val(e, &address).unwrap()
}

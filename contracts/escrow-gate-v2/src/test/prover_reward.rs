//! The share of a forfeited bond paid to whoever submits the settling proof
//! (#503). `proptest_lifecycle` checks the same accounting over random runs.

use super::mock_verifier::MockRiscZeroVerifier;
use super::program_commitment::last_events;
use super::proof_settlement::{dispute_in, proof, Dispute};
use super::*;
use crate::events::{BondSettled, ProverRewarded};
use soroban_sdk::Event;

const IMAGE: [u8; 32] = [7u8; 32];
const INPUT: [u8; 32] = [2u8; 32];
const CLAIM: [u8; 32] = [3u8; 32];
const OTHER: [u8; 32] = [4u8; 32];
const BOND: i128 = 50 * XLM;

/// A challenged submission on a gate that pays provers `bps`. Each bond is 50 XLM
/// and the challenger's split is 20%.
fn mock_dispute(e: &Env, bps: u32) -> Dispute<'_> {
    let verifier = e.register(MockRiscZeroVerifier, ());
    let w = setup_paying(e, default_config(), bps);
    dispute_in(w, &verifier, Some(IMAGE), INPUT, CLAIM)
}

/// Settles with a proof of `output` and checks what the agent, the challenger,
/// the treasury and the prover each end up with, and that the events say so.
fn assert_pays(d: &Dispute, output: [u8; 32], paid: [i128; 4]) {
    let (e, gate) = (&d.w.e, &d.w.client.address);
    let held = d.w.token.balance(gate);
    let (seal, journal) = proof(e, INPUT, output);
    let verdict = if output == CLAIM {
        Verdict::Verified
    } else {
        Verdict::Slashed
    };
    assert_eq!(d.settle(&seal, &journal), Ok(verdict));

    // Before any other call: the host keeps only the last call's events.
    let events = last_events(&d.w);
    let [to_agent, to_challenger, to_treasury, to_prover] = paid;
    let settled = BondSettled {
        submission_id: d.id,
        to_agent,
        to_challenger,
        to_treasury,
        to_prover,
    };
    assert!(events.contains(&settled.to_xdr(e, gate)), "{events:?}");
    let rewarded = ProverRewarded {
        submission_id: d.id,
        prover: d.prover.clone(),
        amount: to_prover,
    };
    assert_eq!(events.contains(&rewarded.to_xdr(e, gate)), to_prover > 0);

    let treasury = d.w.client.get_treasury().unwrap();
    let balances =
        [&d.agent, &d.challenger, &treasury, &d.prover].map(|who| d.w.token.balance(who));
    assert_eq!(balances, paid);
    assert_eq!(held - d.w.token.balance(gate), paid.iter().sum::<i128>());
}

#[test]
fn a_rejected_challenge_pays_the_prover_from_the_challengers_bond() {
    let e = Env::default();
    let d = mock_dispute(&e, 1000);
    assert_pays(&d, CLAIM, [95 * XLM, 0, 0, 5 * XLM]);
}

#[test]
fn an_upheld_challenge_pays_the_prover_from_the_agents_bond() {
    let e = Env::default();
    let d = mock_dispute(&e, 1000);
    assert_pays(&d, OTHER, [0, 60 * XLM, 35 * XLM, 5 * XLM]);
}

#[test]
fn a_zero_share_pays_nothing_and_publishes_no_reward() {
    for (output, paid) in [
        (CLAIM, [100 * XLM, 0, 0, 0]),
        (OTHER, [0, 60 * XLM, 40 * XLM, 0]),
    ] {
        let e = Env::default();
        assert_pays(&mock_dispute(&e, 0), output, paid);
    }
}

#[test]
fn the_largest_share_leaves_the_treasury_nothing_and_never_overpays() {
    let e = Env::default();
    let d = mock_dispute(&e, 8000);
    assert_pays(&d, OTHER, [0, 60 * XLM, 0, 40 * XLM]);
}

#[test]
fn stakes_and_other_bonds_stay_in_the_gate() {
    let e = Env::default();
    let d = mock_dispute(&e, 1000);
    register_rex(&d.w, &Address::generate(&e));
    submit_default(&d.w, &Address::generate(&e));

    assert_pays(&d, OTHER, [0, 60 * XLM, 35 * XLM, 5 * XLM]);
    assert_eq!(
        d.w.token.balance(&d.w.client.address),
        600 * XLM + BOND,
        "the stake and the unsettled bond"
    );
}

#[test]
fn a_repeated_proof_or_finalize_pays_the_prover_once() {
    let e = Env::default();
    let d = mock_dispute(&e, 1000);
    assert_pays(&d, CLAIM, [95 * XLM, 0, 0, 5 * XLM]);

    let (seal, journal) = proof(&e, INPUT, CLAIM);
    d.assert_refused(&seal, &journal, Error::ChallengeAlreadyResolved);
    assert_eq!(d.w.client.finalize(&d.id), Verdict::Verified);
    assert_eq!(d.w.token.balance(&d.prover), 5 * XLM);
}

#[test]
fn a_consensus_settlement_pays_no_prover() {
    let e = Env::default();
    let d = mock_dispute(&e, 1000);
    for _ in 0..3 {
        let rex = Address::generate(&e);
        register_rex(&d.w, &rex);
        d.w.client
            .attest_replay(&rex, &d.id, &BytesN::from_array(&e, &OTHER), &false);
    }
    // A consensus has to leave the proof period to a proof (#509).
    e.ledger().set_timestamp(e.ledger().timestamp() + 3601);
    d.w.client
        .resolve_challenge(&d.id, &ResolutionMethod::ReexecutionConsensus);
    d.w.client.finalize(&d.id);

    let treasury = d.w.client.get_treasury().unwrap();
    assert_eq!(d.w.token.balance(&d.challenger), 60 * XLM);
    assert_eq!(d.w.token.balance(&treasury), 40 * XLM);
}

#[test]
fn naming_the_gate_as_prover_leaves_nothing_behind() {
    let e = Env::default();
    let mut d = mock_dispute(&e, 1000);
    d.prover = d.w.client.address.clone();
    let (seal, journal) = proof(&e, INPUT, OTHER);
    assert_eq!(d.settle(&seal, &journal), Ok(Verdict::Slashed));
    d.assert_agent_slashed();
}

#[test]
fn the_share_is_the_one_copied_at_submit() {
    let e = Env::default();
    let d = mock_dispute(&e, 1000);
    // Nothing changes the gate's share yet, so change it in storage.
    e.as_contract(&d.w.client.address, || {
        crate::storage::set_default_prover_reward_bps(&e, 3000)
    });
    let later = submit_default(&d.w, &Address::generate(&e));

    assert_eq!(d.w.client.get_prover_reward_bps(&d.id), Some(1000));
    assert_eq!(d.w.client.get_prover_reward_bps(&later), Some(3000));
    assert_eq!(d.w.client.get_prover_reward_bps(&99), None);
    assert_pays(&d, OTHER, [0, 60 * XLM, 35 * XLM, 5 * XLM]);
}

#[test]
fn the_constructor_accepts_shares_up_to_the_whole_bond() {
    let e = Env::default();
    // With the 20% challenger split, exactly 10 000.
    setup_paying(&e, default_config(), 8000);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn the_constructor_refuses_shares_over_the_whole_bond() {
    setup_paying(&Env::default(), default_config(), 8001);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn the_constructor_refuses_a_share_that_would_wrap() {
    setup_paying(&Env::default(), default_config(), u32::MAX);
}

#[test]
fn update_config_cannot_raise_the_split_past_what_the_prover_leaves() {
    let e = Env::default();
    let w = setup_paying(&e, default_config(), 1000);
    let split = |bps| ConfigRecord {
        slash_split_challenger_bps: bps,
        ..default_config()
    };
    assert_eq!(
        w.client.try_update_config(&w.admin, &split(9001)),
        Err(Ok(Error::InvalidConfig))
    );
    w.client.update_config(&w.admin, &split(9000));
}

#![cfg(test)]
// A focused set of EscrowGate v1's tests, run against v2 to show the copy
// behaves exactly like v1. The full v1 suite stays in contracts/escrow-gate.

use crate::{EscrowGateV2, EscrowGateV2Client};
use example_marketplace_escrow::{ExampleMarketplaceEscrow, ExampleMarketplaceEscrowClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token, Address, BytesN, Env,
};
use verity_common::{ConfigRecord, Error, Resolution, ResolutionMethod, TaskType, Verdict};

const STROOP: i128 = 1;
const XLM: i128 = 10_000_000 * STROOP;

fn default_config() -> ConfigRecord {
    ConfigRecord {
        min_stake_floor: 500 * XLM,
        quorum_min_reexecutors: 3,
        quorum_supermajority_bps: 6600,
        agent_bond_min_bps: 500,
        challenger_bond_min_bps: 500,
        window_tier_small_ceiling: 100_000 * XLM,
        window_tier_small_s: 3600,
        window_tier_large_s: 86_400,
        slash_split_challenger_bps: 2000,
        reexecutor_slash_bps: 1000,
        voter_reward_bps: 0,
        reexecutor_allowlist: false,
    }
}

struct World<'a> {
    e: Env,
    client: EscrowGateV2Client<'a>,
    admin: Address,
    token: token::Client<'a>,
    token_admin: token::StellarAssetClient<'a>,
}

fn setup(e: &Env) -> World<'_> {
    setup_with(e, default_config())
}

fn setup_with(e: &Env, config: ConfigRecord) -> World<'_> {
    e.mock_all_auths();
    let admin = Address::generate(e);
    let sac = e.register_stellar_asset_contract_v2(admin.clone());
    let token = token::Client::new(e, &sac.address());
    let token_admin = token::StellarAssetClient::new(e, &sac.address());

    let id = e.register(EscrowGateV2, (admin.clone(), sac.address(), config));
    let client = EscrowGateV2Client::new(e, &id);

    World { e: e.clone(), client, admin, token, token_admin }
}

fn fund(w: &World, who: &Address, amount: i128) {
    w.token_admin.mint(who, &amount);
}

fn submit_default(w: &World, agent: &Address) -> u64 {
    fund(w, agent, 1000 * XLM);
    w.client.submit(
        agent,
        &BytesN::from_array(&w.e, &[1u8; 32]),
        &(1000 * XLM),
        &TaskType::Deterministic,
        &BytesN::from_array(&w.e, &[2u8; 32]),
        &BytesN::from_array(&w.e, &[3u8; 32]),
        &(50 * XLM), // 5% of escrow_value, exactly the min bond
    )
}

fn register_rex(w: &World, rex: &Address) {
    fund(w, rex, 2000 * XLM);
    w.client.register_reexecutor(rex, &(600 * XLM));
}

#[test]
fn get_bond_asset_returns_the_token_the_gate_was_deployed_with() {
    let e = Env::default();
    let w = setup(&e);
    assert_eq!(w.client.get_bond_asset(), Some(w.token.address.clone()));

    // A second gate, deployed with another token, reports its own.
    let other = e.register_stellar_asset_contract_v2(w.admin.clone());
    let id = e.register(
        EscrowGateV2,
        (w.admin.clone(), other.address(), default_config()),
    );
    let second = EscrowGateV2Client::new(&e, &id);
    assert_eq!(second.get_bond_asset(), Some(other.address()));
    assert_ne!(second.get_bond_asset(), w.client.get_bond_asset());
}

#[test]
fn submit_transfers_bond_and_creates_pending_submission() {
    let e = Env::default();
    let w = setup(&e);
    let agent = Address::generate(&e);
    let id = submit_default(&w, &agent);

    assert_eq!(w.token.balance(&agent), 950 * XLM);
    assert_eq!(w.token.balance(&w.client.address), 50 * XLM);

    let sub = w.client.get_submission(&id).unwrap();
    assert_eq!(sub.verdict, Verdict::Pending);
    assert!(!sub.finalized);
}

#[test]
fn submit_rejects_bond_below_minimum() {
    let e = Env::default();
    let w = setup(&e);
    let agent = Address::generate(&e);
    fund(&w, &agent, 1000 * XLM);

    let res = w.client.try_submit(
        &agent,
        &BytesN::from_array(&e, &[1u8; 32]),
        &(1000 * XLM),
        &TaskType::Deterministic,
        &BytesN::from_array(&e, &[2u8; 32]),
        &BytesN::from_array(&e, &[3u8; 32]),
        &(10 * XLM), // below the 5% = 50 XLM floor
    );
    assert!(matches!(res, Err(Ok(Error::BondTooLow))));
}

#[test]
fn early_consensus_match_supermajority_allows_finalize_before_window() {
    let e = Env::default();
    let w = setup(&e);
    let agent = Address::generate(&e);
    let id = submit_default(&w, &agent);

    let rex1 = Address::generate(&e);
    let rex2 = Address::generate(&e);
    let rex3 = Address::generate(&e);
    for r in [&rex1, &rex2, &rex3] {
        register_rex(&w, r);
        w.client.attest_replay(r, &id, &BytesN::from_array(&e, &[3u8; 32]), &true);
    }

    // Window is 24h (escrow_value 1000 XLM >= 100,000 XLM ceiling? no —
    // 1000 XLM < 100_000 XLM ceiling, so this is actually the 1h tier).
    // Regardless, finalize succeeds immediately because 3/3 unanimous match
    // votes clears the quorum (3) and supermajority (66%) with zero elapsed
    // time — this IS invariant 1's early path.
    let verdict = w.client.finalize(&id);
    assert_eq!(verdict, Verdict::Verified);
    assert_eq!(w.token.balance(&agent), 1000 * XLM); // bond returned in full
}

#[test]
fn mismatch_supermajority_slashes_agent_bond_without_a_challenge() {
    let e = Env::default();
    let w = setup(&e);
    let agent = Address::generate(&e);
    let id = submit_default(&w, &agent);

    let rex1 = Address::generate(&e);
    let rex2 = Address::generate(&e);
    let rex3 = Address::generate(&e);
    for r in [&rex1, &rex2, &rex3] {
        register_rex(&w, r);
        w.client.attest_replay(r, &id, &BytesN::from_array(&e, &[9u8; 32]), &false);
    }

    let verdict = w.client.finalize(&id);
    assert_eq!(verdict, Verdict::Slashed);
    // Agent never gets the bond back; no challenger exists so it routes to admin.
    assert_eq!(w.token.balance(&agent), 950 * XLM);
    assert_eq!(w.token.balance(&w.admin), 50 * XLM);
}

#[test]
fn window_elapsed_with_no_consensus_and_no_challenge_defaults_verified() {
    let e = Env::default();
    let w = setup(&e);
    let agent = Address::generate(&e);
    let id = submit_default(&w, &agent);

    // One lone match vote: quorum of 3 never reached, so no early consensus.
    let rex1 = Address::generate(&e);
    register_rex(&w, &rex1);
    w.client.attest_replay(&rex1, &id, &BytesN::from_array(&e, &[3u8; 32]), &true);

    e.ledger().set_timestamp(e.ledger().timestamp() + 3601); // past the 1h window
    let verdict = w.client.finalize(&id);
    assert_eq!(verdict, Verdict::Verified);
    assert_eq!(w.token.balance(&agent), 1000 * XLM);

    // Nobody replayed this to quorum, and the record must say so.
    let sub = w.client.get_submission(&id).unwrap();
    assert_eq!(sub.resolution_method, ResolutionMethod::WindowElapsed);
    // A default verdict proves nobody wrong.
    assert_eq!(w.client.try_slash(&rex1, &id), Err(Ok(Error::NotSlashable)));
}

#[test]
fn finalize_is_idempotent_zero_extra_writes_or_transfers() {
    let e = Env::default();
    let w = setup(&e);
    let agent = Address::generate(&e);
    let id = submit_default(&w, &agent);

    e.ledger().set_timestamp(e.ledger().timestamp() + 3601);
    let v1 = w.client.finalize(&id);
    let bal_after_first = w.token.balance(&agent);

    let v2 = w.client.finalize(&id);
    let v3 = w.client.finalize(&id);
    assert_eq!(v1, v2);
    assert_eq!(v2, v3);
    assert_eq!(w.token.balance(&agent), bal_after_first); // no double payout
}

#[test]
fn resolve_challenge_rejects_the_zk_proof_method() {
    let e = Env::default();
    let w = setup(&e);
    let agent = Address::generate(&e);
    let id = submit_default(&w, &agent);

    let challenger = Address::generate(&e);
    fund(&w, &challenger, 1000 * XLM);
    w.client.open_challenge(&challenger, &id, &(50 * XLM));
    for _ in 0..3 {
        let r = Address::generate(&e);
        register_rex(&w, &r);
        w.client.attest_replay(&r, &id, &BytesN::from_array(&e, &[9u8; 32]), &false);
    }

    // resolve_challenge carries no proof, so there is nothing a ZK path could
    // check. It must refuse rather than take anyone's word for one — and
    // leave the challenge exactly as it was.
    assert_eq!(
        w.client.try_resolve_challenge(&id, &ResolutionMethod::ZkProof),
        Err(Ok(Error::InvalidResolutionMethod))
    );
    assert_eq!(
        w.client.try_resolve_challenge(&id, &ResolutionMethod::WindowElapsed),
        Err(Ok(Error::InvalidResolutionMethod))
    );
    let chal = w.client.get_challenge(&id).unwrap();
    assert_eq!(chal.resolution, Resolution::None);
    assert!(!w.client.get_submission(&id).unwrap().finalized);

    // The real path still works afterwards.
    assert_eq!(
        w.client.resolve_challenge(&id, &ResolutionMethod::ReexecutionConsensus),
        Verdict::Slashed
    );
}

#[test]
fn challenge_upheld_slashes_agent_bond_and_pays_challenger() {
    let e = Env::default();
    let w = setup(&e);
    let agent = Address::generate(&e);
    let id = submit_default(&w, &agent);

    let challenger = Address::generate(&e);
    fund(&w, &challenger, 1000 * XLM);
    w.client.open_challenge(&challenger, &id, &(50 * XLM));

    let rex1 = Address::generate(&e);
    let rex2 = Address::generate(&e);
    let rex3 = Address::generate(&e);
    for r in [&rex1, &rex2, &rex3] {
        register_rex(&w, r);
        w.client.attest_replay(r, &id, &BytesN::from_array(&e, &[9u8; 32]), &false);
    }

    let verdict = w.client.resolve_challenge(&id, &ResolutionMethod::ReexecutionConsensus);
    assert_eq!(verdict, Verdict::Slashed);

    // The prevailing challenger gets their own 50 XLM bond back plus 20% of
    // the 50 XLM forfeited agent bond (10 XLM); the other 40 XLM goes to the
    // treasury. Nothing is left in the contract for this submission.
    assert_eq!(w.token.balance(&challenger), 1000 * XLM + 10 * XLM);
    assert_eq!(w.token.balance(&w.admin), 40 * XLM);
    assert_eq!(w.token.balance(&agent), 950 * XLM);
    assert_eq!(w.token.balance(&w.client.address), 3 * 600 * XLM); // only re-executor stake remains
}

#[test]
fn challenge_rejected_verifies_agent() {
    let e = Env::default();
    let w = setup(&e);
    let agent = Address::generate(&e);
    let id = submit_default(&w, &agent);

    let challenger = Address::generate(&e);
    fund(&w, &challenger, 1000 * XLM);
    w.client.open_challenge(&challenger, &id, &(50 * XLM));

    let rex1 = Address::generate(&e);
    let rex2 = Address::generate(&e);
    let rex3 = Address::generate(&e);
    for r in [&rex1, &rex2, &rex3] {
        register_rex(&w, r);
        w.client.attest_replay(r, &id, &BytesN::from_array(&e, &[3u8; 32]), &true);
    }

    let verdict = w.client.resolve_challenge(&id, &ResolutionMethod::ReexecutionConsensus);
    assert_eq!(verdict, Verdict::Verified);
    // The agent gets their bond back plus the losing challenger's forfeited
    // 50 XLM bond; the challenger is out exactly that bond.
    assert_eq!(w.token.balance(&agent), 1000 * XLM + 50 * XLM);
    assert_eq!(w.token.balance(&challenger), 950 * XLM);
    assert_eq!(w.token.balance(&w.client.address), 3 * 600 * XLM);
}

#[test]
fn unresolvable_challenge_expires_and_returns_both_bonds() {
    let e = Env::default();
    let w = setup(&e);
    let agent = Address::generate(&e);
    let id = submit_default(&w, &agent);

    let challenger = Address::generate(&e);
    fund(&w, &challenger, 1000 * XLM);
    w.client.open_challenge(&challenger, &id, &(50 * XLM));

    // One lone vote: below quorum, so no consensus can ever form.
    let rex = Address::generate(&e);
    register_rex(&w, &rex);
    w.client.attest_replay(&rex, &id, &BytesN::from_array(&e, &[3u8; 32]), &true);

    // Still inside the post-challenge window: nothing may move yet.
    e.ledger().with_mut(|l| l.timestamp += 3599);
    assert_eq!(w.client.finalize(&id), Verdict::Pending);
    assert_eq!(w.token.balance(&agent), 950 * XLM);
    assert_eq!(
        w.client.get_challenge(&id).unwrap().resolution,
        Resolution::None
    );

    e.ledger().with_mut(|l| l.timestamp += 1);
    assert_eq!(w.client.finalize(&id), Verdict::ExpiredUnverified);
    assert_eq!(w.token.balance(&agent), 1000 * XLM);
    assert_eq!(w.token.balance(&challenger), 1000 * XLM);
    assert_eq!(w.token.balance(&w.client.address), 600 * XLM);
    // The challenge record says how it ended, instead of looking open forever.
    let closed = w.client.get_challenge(&id).unwrap();
    assert_eq!(closed.resolution, Resolution::Expired);
    assert_eq!(closed.resolution_method, ResolutionMethod::WindowElapsed);

    // Terminal and idempotent like every other verdict; nobody is slashable.
    assert_eq!(w.client.finalize(&id), Verdict::ExpiredUnverified);
    assert_eq!(
        w.client.get_submission(&id).unwrap().resolution_method,
        ResolutionMethod::WindowElapsed
    );
    assert_eq!(w.client.try_slash(&rex, &id), Err(Ok(Error::NotSlashable)));
}

// ---- a marketplace written for v1 works against v2 unchanged ----

/// The marketplace's own `escrow_ref` convention (private to that crate):
/// all zero bytes except the last 8, which hold the escrow id big-endian.
fn escrow_ref_for(e: &Env, escrow_id: u64) -> BytesN<32> {
    let mut bytes = [0u8; 32];
    bytes[24..32].copy_from_slice(&escrow_id.to_be_bytes());
    BytesN::from_array(e, &bytes)
}

#[test]
fn example_marketplace_releases_a_verified_escrow_against_v2() {
    let e = Env::default();
    let w = setup(&e);
    let mkt_id = e.register(ExampleMarketplaceEscrow, (w.client.address.clone(),));
    let mkt = ExampleMarketplaceEscrowClient::new(&e, &mkt_id);

    let poster = Address::generate(&e);
    let agent = Address::generate(&e);
    fund(&w, &poster, 1000 * XLM);
    fund(&w, &agent, 1000 * XLM);
    let escrow_id = mkt.create_escrow(
        &poster,
        &agent,
        &w.token.address,
        &(1000 * XLM),
        &(1000 * XLM),
        &(e.ledger().timestamp() + 86_400),
    );
    let submission_id = w.client.submit(
        &agent,
        &escrow_ref_for(&e, escrow_id),
        &(1000 * XLM),
        &TaskType::Deterministic,
        &BytesN::from_array(&e, &[2u8; 32]),
        &BytesN::from_array(&e, &[3u8; 32]),
        &(50 * XLM),
    );

    // Gated on v2's finalize(): nothing is paid before the window elapses.
    assert!(mkt.try_release(&escrow_id, &submission_id).is_err());
    assert_eq!(w.token.balance(&agent), 950 * XLM);

    e.ledger().set_timestamp(e.ledger().timestamp() + 3601);
    mkt.release(&escrow_id, &submission_id);

    // The marketplace decoded v2's SubmissionRecord as Verified: the agent
    // gets its returned bond and the bounty, and the escrow is spent.
    let sub = w.client.get_submission(&submission_id).unwrap();
    assert_eq!(sub.verdict, Verdict::Verified);
    assert_eq!(w.token.balance(&agent), 950 * XLM + 50 * XLM + 1000 * XLM);
    assert_eq!(w.token.balance(&mkt_id), 0);
    assert!(mkt.get_escrow(&escrow_id).unwrap().released);
}

// ── The proof journal (#497) ─────────────────────────────────────────────────

mod journal {
    use crate::journal::{decode, digest, Journal, JOURNAL_LEN, JOURNAL_VERSION};
    use soroban_sdk::{Bytes, BytesN, Env};
    use verity_common::Error;

    /// A journal laid out as `prover/JOURNAL.md` fixes it: version, input hash, output hash.
    fn journal_bytes(e: &Env, version: [u8; 4], input: u8, output: u8) -> Bytes {
        let mut raw = [0u8; 68];
        raw[0..4].copy_from_slice(&version);
        raw[4..36].fill(input);
        raw[36..68].fill(output);
        Bytes::from_slice(e, &raw)
    }

    fn hex32(e: &Env, hex: &str) -> BytesN<32> {
        let mut out = [0u8; 32];
        for (i, byte) in out.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap();
        }
        BytesN::from_array(e, &out)
    }

    #[test]
    fn a_version_1_journal_decodes_to_its_fields_and_digest() {
        let e = Env::default();
        let bytes = journal_bytes(&e, [0, 0, 0, 1], 0x11, 0x22);

        assert_eq!(
            decode(&e, &bytes),
            Ok(Journal {
                version: JOURNAL_VERSION,
                input_hash: BytesN::from_array(&e, &[0x11; 32]),
                output_hash: BytesN::from_array(&e, &[0x22; 32]),
            })
        );
        // Computed outside the contract (node:crypto) over the same 68 bytes.
        assert_eq!(
            digest(&e, &bytes),
            hex32(&e, "22892f9a092fc1bf62fdfc5b81b1c7a2c207e5d9d636216b3ac5ec49f2481cb4")
        );
    }

    #[test]
    fn a_no_output_journal_decodes_with_a_zero_output_hash() {
        let e = Env::default();
        let bytes = journal_bytes(&e, [0, 0, 0, 1], 0x11, 0x00);

        let journal = decode(&e, &bytes).unwrap();
        assert_eq!(journal.output_hash, BytesN::from_array(&e, &[0u8; 32]));
        assert_eq!(journal.input_hash, BytesN::from_array(&e, &[0x11; 32]));
        assert_eq!(
            digest(&e, &bytes),
            hex32(&e, "0cf1c69cb7184fde6ddafe45c8fd63cd884c3caa8c2018b1b3198e018567e7b9")
        );
    }

    #[test]
    fn any_length_but_68_is_malformed() {
        let e = Env::default();
        for len in [0u32, 1, 4, 36, 67, 69, 100, 1000] {
            // A valid version prefix, so only the length is wrong.
            let mut raw = std::vec![0u8; len as usize];
            if len >= 4 {
                raw[3] = 1;
            }
            assert_eq!(
                decode(&e, &Bytes::from_slice(&e, &raw)),
                Err(Error::JournalMalformed),
                "{len} bytes"
            );
        }
    }

    #[test]
    fn decode_never_panics_on_any_length_up_to_1000() {
        let e = Env::default();
        for len in 0..=1000u32 {
            let raw: std::vec::Vec<u8> = (0..len).map(|i| (i * 31 % 256) as u8).collect();
            let result = decode(&e, &Bytes::from_slice(&e, &raw));
            if len == JOURNAL_LEN {
                // These bytes start 00 1f 3e 5d: a version, but not 1.
                assert_eq!(result, Err(Error::JournalVersionUnsupported));
            } else {
                assert_eq!(result, Err(Error::JournalMalformed), "{len} bytes");
            }
        }
    }

    #[test]
    fn any_version_but_1_is_unsupported() {
        let e = Env::default();
        for version in [
            [0, 0, 0, 0],
            [0, 0, 0, 2],
            [0xff, 0xff, 0xff, 0xff],
            // 1 written little-endian is 16777216 big-endian: still not version 1.
            [1, 0, 0, 0],
        ] {
            assert_eq!(
                decode(&e, &journal_bytes(&e, version, 0x11, 0x22)),
                Err(Error::JournalVersionUnsupported),
                "{version:?}"
            );
        }
    }

    #[test]
    fn a_short_journal_is_malformed_whatever_its_version_says() {
        let e = Env::default();
        let mut raw = [0u8; 67];
        raw[3] = 2;
        assert_eq!(
            decode(&e, &Bytes::from_slice(&e, &raw)),
            Err(Error::JournalMalformed)
        );
        assert_eq!(JOURNAL_LEN, 68);
    }
}

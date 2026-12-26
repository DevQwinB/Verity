//! Replay votes signed with ML-DSA-44 (#513), a post-quantum signature scheme
//! (FIPS 204) that Soroban verifies since protocol 30 (CAP-0087). The signature
//! comes on top of the re-executor's Stellar authorization and never replaces it.
//!
//! ML-DSA-44 is the smallest and cheapest of the three parameter sets. A forged
//! vote is only worth something until its submission is settled, days later, so
//! the larger sets would add cost to every vote for a margin it does not need.
//!
//! # What is signed
//!
//! The 32-byte message below, with "pure" ML-DSA (not HashML-DSA) and an empty
//! context string:
//!
//! ```text
//! sha256( "verity-vote-v1"          14 bytes, ASCII
//!      || network id                32 bytes, sha256 of the network passphrase
//!      || this contract's address   40 bytes, the XDR of its ScVal
//!      || submission_id              8 bytes, big-endian
//!      || output_hash               32 bytes
//!      || matched )                  1 byte, 1 or 0
//! ```
//!
//! Every field has a fixed length, so no two votes share a message, and a signature
//! is good for one network, one gate, one submission and one direction.
//! `testdata/mldsa_vote_vector.json` is a worked example.

use soroban_sdk::{xdr::ToXdr, Bytes, BytesN, Env};

pub const VOTE_DOMAIN: &[u8; 14] = b"verity-vote-v1";
/// The FIPS 204 encodings of an ML-DSA-44 public key and signature.
pub const PUBLIC_KEY_LEN: usize = 1312;
pub const SIGNATURE_LEN: usize = 2420;

pub type PublicKey = BytesN<PUBLIC_KEY_LEN>;
pub type Signature = BytesN<SIGNATURE_LEN>;

/// The bytes [`vote_message`] hashes.
pub fn vote_preimage(
    e: &Env,
    submission_id: u64,
    output_hash: &BytesN<32>,
    matched: bool,
) -> Bytes {
    let mut preimage = Bytes::from_array(e, VOTE_DOMAIN);
    preimage.append(e.ledger().network_id().as_ref());
    preimage.append(&e.current_contract_address().to_xdr(e));
    preimage.extend_from_array(&submission_id.to_be_bytes());
    preimage.append(output_hash.as_ref());
    preimage.push_back(matched as u8);
    preimage
}

/// The message a re-executor signs for one vote on this gate.
pub fn vote_message(
    e: &Env,
    submission_id: u64,
    output_hash: &BytesN<32>,
    matched: bool,
) -> BytesN<32> {
    let preimage = vote_preimage(e, submission_id, output_hash, matched);
    e.crypto().sha256(&preimage).to_bytes()
}

/// Returns only if `signature` is `key`'s over `message`. Otherwise the host
/// traps (`Error(Crypto, InvalidInput)`), which undoes the whole call. It gives
/// the contract no chance to return an error of its own.
pub fn verify(e: &Env, key: &PublicKey, message: &BytesN<32>, signature: &Signature) {
    e.crypto()
        .ml_dsa_44_verify(key, message.as_ref(), signature, &Bytes::new(e));
}

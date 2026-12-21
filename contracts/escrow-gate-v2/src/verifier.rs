use soroban_sdk::{contractclient, Address, Bytes, BytesN, Env};
use verity_common::Error;

/// Interface to the external RISC Zero Groth16 verifier contract.
///
/// The verifier's `verify(journal_sha256, image_id, seal)` accepts a journal digest,
/// an image id and a proof seal and returns `true` only when the proof verifies
/// against the declared program's image id. Every refusal path (panic, contract
/// error, or `false`) is mapped to `Err(Error::ProofRejected)` so the calling
/// transaction never traps on a rejected seal.
#[soroban_sdk::contractclient(name = "RiscZeroVerifierClient")]
pub trait RiscZeroVerifier {
    /// Verifies a receipt by submitting the seal, image id and journal digest to the
    /// verifier contract at `verifier`. Returns `Ok(())` only when the verifier
    /// accepts; any refusal becomes `Err(Error::ProofRejected)`.
    fn verify_receipt(
        e: &Env,
        verifier: &Address,
        seal: &Bytes,
        image_id: &BytesN<32>,
        journal_digest: &BytesN<32>,
    ) -> Result<(), Error> {
        let client = RiscZeroVerifierClient::new(e, verifier);
        match client.try_verify(journal_digest, image_id, seal) {
            Ok(Ok(())) => Ok(()),
            Ok(Err(err)) => Err(err),
            Err(_) => Err(Error::ProofRejected),
        }
    }
}

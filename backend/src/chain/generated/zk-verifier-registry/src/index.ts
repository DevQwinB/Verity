import { Buffer } from "buffer";
import { Address } from "@stellar/stellar-sdk";
import {
  AssembledTransaction,
  Client as ContractClient,
  ClientOptions as ContractClientOptions,
  MethodOptions,
  Result,
  Spec as ContractSpec,
} from "@stellar/stellar-sdk/contract";
import type {
  u32,
  i32,
  u64,
  i64,
  u128,
  i128,
  u256,
  i256,
  Option,
  Timepoint,
  Duration,
} from "@stellar/stellar-sdk/contract";
export * from "@stellar/stellar-sdk";
export * as contract from "@stellar/stellar-sdk/contract";
export * as rpc from "@stellar/stellar-sdk/rpc";

if (typeof window !== "undefined") {
  //@ts-ignore Buffer exists
  window.Buffer = window.Buffer || Buffer;
}









export type Verdict = {tag: "Pending", values: void} | {tag: "Verified", values: void} | {tag: "Disputed", values: void} | {tag: "Slashed", values: void} | {tag: "ExpiredUnverified", values: void};

/**
 * The shape of task a submission claims to have completed.
 * `Unverifiable` is reserved: `EscrowGate::submit` rejects it with
 * `Error::InvalidTaskType`, so no submission can carry it today.
 */
export type TaskType = {tag: "Deterministic", values: void} | {tag: "Retrieval", values: void} | {tag: "Unverifiable", values: void};

export type Resolution = {tag: "None", values: void} | {tag: "Upheld", values: void} | {tag: "Rejected", values: void} | {tag: "Expired", values: void};


/**
 * One re-executor's vote on one submission, as `EscrowGate::get_vote` reads
 * it back from storage.
 */
export interface VoteRecord {
  /**
 * How it voted: `true` if its replay matched the claimed output hash.
 */
matched: boolean;
  /**
 * Its attestation lock on this submission has been released.
 */
released: boolean;
  /**
 * The voter reward it has drawn for this submission so far.
 */
reward_paid: i128;
  /**
 * It was slashed for a wrong vote on this submission.
 */
slashed: boolean;
  /**
 * The stake its vote was tallied with, fixed when it voted. A reward is
 * shared by this weight, and a later slash or top-up does not change it.
 */
weight: i128;
}


export interface ConfigRecord {
  /**
 * Minimum agent bond as bps of escrow_value, e.g. 500 = 5%.
 */
agent_bond_min_bps: u32;
  /**
 * Minimum challenger bond as bps of escrow_value.
 */
challenger_bond_min_bps: u32;
  min_stake_floor: i128;
  quorum_min_reexecutors: u32;
  /**
 * Basis points, must be in [5100, 10000] — bounds enforced at update_config time.
 */
quorum_supermajority_bps: u32;
  /**
 * When true, only re-executors the admin has approved may attest. Meant
 * for networks where stake is free (testnet), where an open voter set
 * can be captured at no cost.
 */
reexecutor_allowlist: boolean;
  /**
 * Share of a wrong-side re-executor's stake forfeited when a bonded
 * consensus proves their vote wrong. Set on-chain so the amount is never
 * a caller's choice; 0 disables re-executor slashing.
 */
reexecutor_slash_bps: u32;
  /**
 * Share of a slashed amount that goes to the prevailing challenger; the
 * remainder goes to the treasury. Fixed in practice —
 * treated as effectively immutable governance, not a per-dispute lever.
 */
slash_split_challenger_bps: u32;
  /**
 * Share of every amount forfeited on a consensus verdict (an agent's
 * bond, a losing challenger's bond, a wrong voter's slash) that is set
 * aside for the re-executors who voted on the winning side. Together
 * with slash_split_challenger_bps it may not exceed 10000; 0 pays no
 * rewards.
 */
voter_reward_bps: u32;
  window_tier_large_s: u64;
  /**
 * escrow_value strictly below this uses the "small" window tier.
 */
window_tier_small_ceiling: i128;
  window_tier_small_s: u64;
}


export interface ReexecutorInfo {
  active: boolean;
  /**
 * Set by the admin through EscrowGate::set_reexecutor_approved. Only
 * consulted while ConfigRecord::reexecutor_allowlist is on.
 */
approved: boolean;
  joined_at: u64;
  /**
 * Count of attestations this reexecutor has made on submissions that are
 * not yet finalized/resolved. Stake cannot be withdrawn below
 * min_stake_floor while this is nonzero — see EscrowGate::withdraw_stake
 * and EscrowGate::release_attestation_lock.
 */
open_attestations: u32;
  stake_amount: i128;
}


export interface ChallengeRecord {
  bond: i128;
  challenger: string;
  opened_at: u64;
  resolution: Resolution;
  resolution_method: ResolutionMethod;
}

/**
 * `ManualReview` is deliberately NOT a variant here. On-chain resolution must be
 * derivable from already-committed state (attestation tallies or a registered
 * ZK verifier's boolean result) with zero admin-discretionary paths. A
 * challenge that cannot be resolved expires on-chain as `ExpiredUnverified`.
 * 
 * `None` (rather than wrapping this in `Option<ResolutionMethod>` on the
 * containing structs) is a deliberate soroban-sdk contracttype workaround:
 * `Option<CustomEnum>` fields fail to derive their ScVal conversion in
 * soroban-sdk 27's #[contracttype] macro for simple (data-less) enums, so a
 * dedicated `None` variant is used as the "not yet set" sentinel instead.
 * 
 * `WindowElapsed` marks a verdict nobody actually established: the window
 * closed without a bonded consensus. It is kept distinct from
 * `ReexecutionConsensus` so a submission that was never replayed to quorum
 * can never be presented as one that was, and so nobody is slashed for it.
 * 
 * `ZkProof` is reserved for Phase 2. No entrypoint accepts it today.
 */
export type ResolutionMethod = {tag: "None", values: void} | {tag: "ReexecutionConsensus", values: void} | {tag: "ZkProof", values: void} | {tag: "WindowElapsed", values: void};


export interface SubmissionRecord {
  agent: string;
  bond_amount: i128;
  bonded_weight_matched: i128;
  bonded_weight_mismatched: i128;
  cfg_challenger_bond_min_bps: u32;
  cfg_quorum_min_reexecutors: u32;
  cfg_quorum_supermajority_bps: u32;
  cfg_reexecutor_slash_bps: u32;
  cfg_slash_split_challenger_bps: u32;
  cfg_voter_reward_bps: u32;
  challenge_window_s: u64;
  claimed_output_hash: Buffer;
  escrow_ref: Buffer;
  escrow_value: i128;
  finalized: boolean;
  id: u64;
  input_hash: Buffer;
  match_votes: u32;
  mismatch_votes: u32;
  resolution_method: ResolutionMethod;
  submitted_at: u64;
  task_type: TaskType;
  verdict: Verdict;
}

export const Errors = {
  /**
   * Reserved: not returned by any entrypoint (each constructor runs once, at deployment).
   */
  1: {message:"AlreadyInitialized"},
  /**
   * A value a constructor stores is missing (EscrowGate's admin, config, bond asset or treasury,
   * the registry's admin, the marketplace's gate), from any entrypoint that reads it.
   */
  2: {message:"NotInitialized"},
  /**
   * Not the stored admin: EscrowGate `update_config`, `set_reexecutor_approved`,
   * `propose_admin`, `set_treasury`; registry `register_verifier`, `deregister_verifier`,
   * `propose_admin`.
   */
  3: {message:"NotAdmin"},
  /**
   * EscrowGate's constructor and `update_config`: a `ConfigRecord` field is out of range (a bps
   * over 10,000 or a required one zero, a minimum not met, window tiers out of order).
   */
  4: {message:"InvalidConfig"},
  /**
   * Checked arithmetic on an amount, share or vote weight overflowed, in any EscrowGate
   * entrypoint that changes state other than the constructor and the admin ones.
   */
  5: {message:"Overflow"},
  /**
   * An amount is zero or negative: EscrowGate `register_reexecutor` and `withdraw_stake`, the
   * marketplace's `create_escrow`. `withdraw_stake` also returns it for more than is staked.
   */
  6: {message:"InvalidAmount"},
  /**
   * `accept_admin` with no admin transfer proposed (EscrowGate and ZkVerifierRegistry).
   */
  7: {message:"NoPendingAdmin"},
  /**
   * `accept_admin` by an address other than the proposed admin (EscrowGate and
   * ZkVerifierRegistry).
   */
  8: {message:"NotPendingAdmin"},
  /**
   * No such submission: EscrowGate entrypoints taking a `submission_id` (not the getters). The
   * marketplace: an unknown escrow id, or in `release` a submission the gate lacks or that names
   * another agent or escrow.
   */
  10: {message:"SubmissionNotFound"},
  /**
   * A bond is zero or below its minimum share of `escrow_value`: the agent's in EscrowGate
   * `submit`, the challenger's in `open_challenge`.
   */
  11: {message:"BondTooLow"},
  /**
   * EscrowGate `submit` with `TaskType::Unverifiable`.
   */
  12: {message:"InvalidTaskType"},
  /**
   * `escrow_value` is zero or negative (EscrowGate `submit`, the marketplace's `create_escrow`),
   * or, in the marketplace's `release`, differs from the escrow's.
   */
  13: {message:"InvalidEscrowValue"},
  /**
   * EscrowGate `submit` with an all-zero output hash.
   */
  14: {message:"InvalidOutputHash"},
  /**
   * Not a registered re-executor: EscrowGate `set_reexecutor_approved`, `withdraw_stake`,
   * `release_attestation_lock`, `slash`; `attest_replay` also when inactive or below the floor.
   */
  20: {message:"ReexecutorNotActive"},
  /**
   * Reserved: not returned by any entrypoint.
   */
  21: {message:"StakeBelowFloor"},
  /**
   * EscrowGate `withdraw_stake` while the re-executor has attestations whose lock is not yet
   * released.
   */
  22: {message:"StakeLockedByOpenAttestation"},
  /**
   * EscrowGate `attest_replay` by a re-executor that has already voted on this submission.
   */
  23: {message:"AlreadyAttested"},
  /**
   * Reserved: not returned by any entrypoint.
   */
  24: {message:"ReexecutorAlreadyRegistered"},
  /**
   * EscrowGate `release_attestation_lock` or `slash` when the re-executor's lock on this
   * submission is already released.
   */
  25: {message:"AttestationAlreadyReleased"},
  /**
   * The submission is not finalized yet: EscrowGate `release_attestation_lock`, `slash`,
   * `claim_voter_reward`.
   */
  26: {message:"SubmissionNotFinalized"},
  /**
   * EscrowGate `attest_replay` while `reexecutor_allowlist` is on and the re-executor is not
   * approved.
   */
  27: {message:"ReexecutorNotApproved"},
  /**
   * EscrowGate `attest_replay` whose `matched` disagrees with whether `output_hash` equals the
   * claimed output hash.
   */
  28: {message:"VoteContradictsHash"},
  /**
   * EscrowGate `attest_replay` by the submission's own agent.
   */
  29: {message:"AgentCannotAttest"},
  /**
   * EscrowGate `open_challenge` on a submission that already has a challenge.
   */
  30: {message:"ChallengeAlreadyOpen"},
  /**
   * EscrowGate `resolve_challenge` on a submission with no challenge.
   */
  31: {message:"ChallengeNotFound"},
  /**
   * Too late, in two situations: the submission is finalized (EscrowGate `attest_replay`,
   * `open_challenge`) or its window is over (`open_challenge`; `attest_replay` if unchallenged).
   */
  32: {message:"ChallengeWindowClosed"},
  /**
   * ExampleMarketplaceEscrow `release` while the gate's verdict is still `Pending` or
   * `Disputed`.
   */
  33: {message:"ChallengeWindowNotElapsed"},
  /**
   * Reserved: not returned by any entrypoint.
   */
  34: {message:"NoUnresolvedChallenge"},
  /**
   * EscrowGate `resolve_challenge` on a challenge that is already resolved.
   */
  35: {message:"ChallengeAlreadyResolved"},
  /**
   * EscrowGate `open_challenge` by the submission's own agent.
   */
  36: {message:"AgentCannotChallenge"},
  /**
   * ExampleMarketplaceEscrow `create_escrow` with a deadline at or before the current ledger
   * time.
   */
  37: {message:"DeadlineInThePast"},
  /**
   * ExampleMarketplaceEscrow `refund_expired` before the escrow's deadline plus its grace
   * period.
   */
  38: {message:"DeadlineNotElapsed"},
  /**
   * ExampleMarketplaceEscrow `refund_expired` on an escrow already paid out or refunded.
   */
  39: {message:"AlreadyReleased"},
  /**
   * Reserved: not returned by any entrypoint.
   */
  40: {message:"NotUpheldResolution"},
  /**
   * EscrowGate `slash` of a re-executor already slashed on this submission.
   */
  41: {message:"AlreadySlashed"},
  /**
   * Not slashable, in two situations: the re-executor never voted on this submission (EscrowGate
   * `slash`, `release_attestation_lock`), or voted with the outcome (`slash`).
   */
  42: {message:"PartyNotOnWrongSide"},
  /**
   * EscrowGate `resolve_challenge` by re-execution consensus when no bonded supermajority has
   * formed.
   */
  44: {message:"InsufficientConsensus"},
  /**
   * EscrowGate `resolve_challenge` with a method other than `ReexecutionConsensus` (v1 refuses
   * `ZkProof`).
   */
  45: {message:"InvalidResolutionMethod"},
  /**
   * EscrowGate `slash` when the verdict has no wrong side (neither `Verified` nor `Slashed`), or
   * the slash would take nothing.
   */
  46: {message:"NotSlashable"},
  /**
   * EscrowGate `open_challenge` after the re-executors have already reached a consensus.
   */
  47: {message:"ConsensusAlreadyReached"},
  /**
   * ZkVerifierRegistry `deregister_verifier` or `verify_proof` for a proof system with no
   * verifier.
   */
  50: {message:"VerifierNotRegistered"},
  /**
   * ZkVerifierRegistry `register_verifier` for a proof system that already has one.
   */
  51: {message:"VerifierAlreadyRegistered"},
  /**
   * Reserved for proof verification: not returned by any entrypoint yet. EscrowGate v2 is to
   * return it for a proof the verifier rejects.
   */
  52: {message:"ProofRejected"},
  /**
   * The escrow pins an input (`input_hash` on `EscrowRecord`), and the
   * submission was made on a different one.
   */
  61: {message:"EscrowInputMismatch"},
  /**
   * `submit` names an `image_id` the admin has not registered.
   */
  70: {message:"ImageNotRegistered"},
  /**
   * An `image_id` is given for a `Retrieval` task.
   */
  71: {message:"ImageNotAllowedForTask"},
  /**
   * A proof is offered for a submission that committed no `image_id`.
   */
  72: {message:"NotProofEligible"},
  /**
   * The journal bytes have the wrong length or shape.
   */
  73: {message:"JournalMalformed"},
  /**
   * The journal's format version is not one the contract knows.
   */
  74: {message:"JournalVersionUnsupported"},
  /**
   * The journal's input hash differs from the submission's `input_hash`.
   */
  75: {message:"JournalInputMismatch"},
  /**
   * The admin registers an `image_id` twice.
   */
  76: {message:"ImageAlreadyRegistered"},
  60: {message:"EscrowNotFound"}
}

export interface Client {
  /**
   * Construct and simulate a get_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_admin: (options?: MethodOptions) => Promise<AssembledTransaction<Option<string>>>

  /**
   * Construct and simulate a accept_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Second half: the proposed address takes the role. Only that address
   * can call this, and it has to sign.
   */
  accept_admin: ({new_admin}: {new_admin: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_verifier transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The verifier contract registered for `proof_system`, or `None` for a
   * name never registered or since deregistered. Read-only, and needs no
   * auth: it is the address `verify_proof` would call.
   */
  get_verifier: ({proof_system}: {proof_system: string}, options?: MethodOptions) => Promise<AssembledTransaction<Option<string>>>

  /**
   * Construct and simulate a verify_proof transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * There is no code path here that returns `true` for an unregistered
   * proof system, for any input, including empty/garbage/malformed proof
   * bytes, or bytes valid for a different registered system — this is the
   * concrete mechanism behind invariant 4. If registered (Phase 2 only),
   * this performs a real cross-contract call into the registered verifier
   * and returns its boolean unmodified; the registry never fabricates a
   * result itself.
   * 
   * This is the generic `bool` path, and EscrowGate v2 does not use it: the
   * RISC Zero verifier reports a bad proof as a contract error, not
   * `false`, so v2 calls the verifier address it froze at submit directly.
   */
  verify_proof: ({proof_system, submission_id, proof}: {proof_system: string, submission_id: u64, proof: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<boolean>>>

  /**
   * Construct and simulate a is_registered transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  is_registered: ({proof_system}: {proof_system: string}, options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

  /**
   * Construct and simulate a propose_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * First half of handing the admin role to another address, as in
   * EscrowGate. Nothing changes hands until that address calls
   * `accept_admin`, and a later proposal replaces this one.
   */
  propose_admin: ({admin, new_admin}: {admin: string, new_admin: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a list_verifiers transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  list_verifiers: (options?: MethodOptions) => Promise<AssembledTransaction<Array<string>>>

  /**
   * Construct and simulate a get_pending_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * The address a `propose_admin` is waiting on, if there is one.
   */
  get_pending_admin: (options?: MethodOptions) => Promise<AssembledTransaction<Option<string>>>

  /**
   * Construct and simulate a register_verifier transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Additive-only, admin-gated capability grant: which proof systems
   * *exist*, and which contract verifies each. EscrowGate v1 never consults
   * this registry (its resolve_challenge rejects ZkProof outright).
   * EscrowGate v2 reads it as a directory, once, when a provable submission
   * is made: it calls `get_verifier("risc0_g16")` and freezes that address
   * for the submission. Registering, replacing or deregistering a verifier
   * here therefore only affects submissions made afterwards, and cannot
   * decide a dispute on one already made.
   */
  register_verifier: ({admin, proof_system, verifier_contract}: {admin: string, proof_system: string, verifier_contract: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a deregister_verifier transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Lets a compromised or retired verifier be pulled without ever adding an
   * implicit accept path elsewhere in verify_proof.
   */
  deregister_verifier: ({admin, proof_system}: {admin: string, proof_system: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

}
export class Client extends ContractClient {
  static async deploy<T = Client>(
        /** Constructor/Initialization Args for the contract's `__constructor` method */
        {admin}: {admin: string},
    /** Options for initializing a Client as well as for calling a method, with extras specific to deploying. */
    options: MethodOptions &
      Omit<ContractClientOptions, "contractId"> & {
        /** The hash of the Wasm blob, which must already be installed on-chain. */
        wasmHash: Buffer | string;
        /** Salt used to generate the contract's ID. Passed through to {@link Operation.createCustomContract}. Default: random. */
        salt?: Buffer | Uint8Array;
        /** The format used to decode `wasmHash`, if it's provided as a string. */
        format?: "hex" | "base64";
      }
  ): Promise<AssembledTransaction<T>> {
    return ContractClient.deploy({admin}, options)
  }
  constructor(public readonly options: ContractClientOptions) {
    super(
      new ContractSpec([ "AAAAAAAAAAAAAAAJZ2V0X2FkbWluAAAAAAAAAAAAAAEAAAPoAAAAEw==",
        "AAAAAAAAAGZTZWNvbmQgaGFsZjogdGhlIHByb3Bvc2VkIGFkZHJlc3MgdGFrZXMgdGhlIHJvbGUuIE9ubHkgdGhhdCBhZGRyZXNzCmNhbiBjYWxsIHRoaXMsIGFuZCBpdCBoYXMgdG8gc2lnbi4AAAAAAAxhY2NlcHRfYWRtaW4AAAABAAAAAAAAAAluZXdfYWRtaW4AAAAAAAATAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAALxUaGUgdmVyaWZpZXIgY29udHJhY3QgcmVnaXN0ZXJlZCBmb3IgYHByb29mX3N5c3RlbWAsIG9yIGBOb25lYCBmb3IgYQpuYW1lIG5ldmVyIHJlZ2lzdGVyZWQgb3Igc2luY2UgZGVyZWdpc3RlcmVkLiBSZWFkLW9ubHksIGFuZCBuZWVkcyBubwphdXRoOiBpdCBpcyB0aGUgYWRkcmVzcyBgdmVyaWZ5X3Byb29mYCB3b3VsZCBjYWxsLgAAAAxnZXRfdmVyaWZpZXIAAAABAAAAAAAAAAxwcm9vZl9zeXN0ZW0AAAARAAAAAQAAA+gAAAAT",
        "AAAAAAAAAn1UaGVyZSBpcyBubyBjb2RlIHBhdGggaGVyZSB0aGF0IHJldHVybnMgYHRydWVgIGZvciBhbiB1bnJlZ2lzdGVyZWQKcHJvb2Ygc3lzdGVtLCBmb3IgYW55IGlucHV0LCBpbmNsdWRpbmcgZW1wdHkvZ2FyYmFnZS9tYWxmb3JtZWQgcHJvb2YKYnl0ZXMsIG9yIGJ5dGVzIHZhbGlkIGZvciBhIGRpZmZlcmVudCByZWdpc3RlcmVkIHN5c3RlbSDigJQgdGhpcyBpcyB0aGUKY29uY3JldGUgbWVjaGFuaXNtIGJlaGluZCBpbnZhcmlhbnQgNC4gSWYgcmVnaXN0ZXJlZCAoUGhhc2UgMiBvbmx5KSwKdGhpcyBwZXJmb3JtcyBhIHJlYWwgY3Jvc3MtY29udHJhY3QgY2FsbCBpbnRvIHRoZSByZWdpc3RlcmVkIHZlcmlmaWVyCmFuZCByZXR1cm5zIGl0cyBib29sZWFuIHVubW9kaWZpZWQ7IHRoZSByZWdpc3RyeSBuZXZlciBmYWJyaWNhdGVzIGEKcmVzdWx0IGl0c2VsZi4KClRoaXMgaXMgdGhlIGdlbmVyaWMgYGJvb2xgIHBhdGgsIGFuZCBFc2Nyb3dHYXRlIHYyIGRvZXMgbm90IHVzZSBpdDogdGhlClJJU0MgWmVybyB2ZXJpZmllciByZXBvcnRzIGEgYmFkIHByb29mIGFzIGEgY29udHJhY3QgZXJyb3IsIG5vdApgZmFsc2VgLCBzbyB2MiBjYWxscyB0aGUgdmVyaWZpZXIgYWRkcmVzcyBpdCBmcm96ZSBhdCBzdWJtaXQgZGlyZWN0bHkuAAAAAAAADHZlcmlmeV9wcm9vZgAAAAMAAAAAAAAADHByb29mX3N5c3RlbQAAABEAAAAAAAAADXN1Ym1pc3Npb25faWQAAAAAAAAGAAAAAAAAAAVwcm9vZgAAAAAAAA4AAAABAAAD6QAAAAEAAAAD",
        "AAAAAAAAAGBSdW5zIG9uY2UsIGF0b21pY2FsbHkgd2l0aCBkZXBsb3ltZW50LCBzbyBub2JvZHkgYnV0IHRoZSBkZXBsb3llciBjYW4KZXZlciBjbGFpbSB0aGUgYWRtaW4gcm9sZS4AAAANX19jb25zdHJ1Y3RvcgAAAAAAAAEAAAAAAAAABWFkbWluAAAAAAAAEwAAAAA=",
        "AAAAAAAAAAAAAAANaXNfcmVnaXN0ZXJlZAAAAAAAAAEAAAAAAAAADHByb29mX3N5c3RlbQAAABEAAAABAAAAAQ==",
        "AAAAAAAAALFGaXJzdCBoYWxmIG9mIGhhbmRpbmcgdGhlIGFkbWluIHJvbGUgdG8gYW5vdGhlciBhZGRyZXNzLCBhcyBpbgpFc2Nyb3dHYXRlLiBOb3RoaW5nIGNoYW5nZXMgaGFuZHMgdW50aWwgdGhhdCBhZGRyZXNzIGNhbGxzCmBhY2NlcHRfYWRtaW5gLCBhbmQgYSBsYXRlciBwcm9wb3NhbCByZXBsYWNlcyB0aGlzIG9uZS4AAAAAAAANcHJvcG9zZV9hZG1pbgAAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAAAAAAJbmV3X2FkbWluAAAAAAAAEwAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAAAAAAAAAAAObGlzdF92ZXJpZmllcnMAAAAAAAAAAAABAAAD6gAAABE=",
        "AAAAAAAAAD1UaGUgYWRkcmVzcyBhIGBwcm9wb3NlX2FkbWluYCBpcyB3YWl0aW5nIG9uLCBpZiB0aGVyZSBpcyBvbmUuAAAAAAAAEWdldF9wZW5kaW5nX2FkbWluAAAAAAAAAAAAAAEAAAPoAAAAEw==",
        "AAAAAAAAAghBZGRpdGl2ZS1vbmx5LCBhZG1pbi1nYXRlZCBjYXBhYmlsaXR5IGdyYW50OiB3aGljaCBwcm9vZiBzeXN0ZW1zCipleGlzdCosIGFuZCB3aGljaCBjb250cmFjdCB2ZXJpZmllcyBlYWNoLiBFc2Nyb3dHYXRlIHYxIG5ldmVyIGNvbnN1bHRzCnRoaXMgcmVnaXN0cnkgKGl0cyByZXNvbHZlX2NoYWxsZW5nZSByZWplY3RzIFprUHJvb2Ygb3V0cmlnaHQpLgpFc2Nyb3dHYXRlIHYyIHJlYWRzIGl0IGFzIGEgZGlyZWN0b3J5LCBvbmNlLCB3aGVuIGEgcHJvdmFibGUgc3VibWlzc2lvbgppcyBtYWRlOiBpdCBjYWxscyBgZ2V0X3ZlcmlmaWVyKCJyaXNjMF9nMTYiKWAgYW5kIGZyZWV6ZXMgdGhhdCBhZGRyZXNzCmZvciB0aGUgc3VibWlzc2lvbi4gUmVnaXN0ZXJpbmcsIHJlcGxhY2luZyBvciBkZXJlZ2lzdGVyaW5nIGEgdmVyaWZpZXIKaGVyZSB0aGVyZWZvcmUgb25seSBhZmZlY3RzIHN1Ym1pc3Npb25zIG1hZGUgYWZ0ZXJ3YXJkcywgYW5kIGNhbm5vdApkZWNpZGUgYSBkaXNwdXRlIG9uIG9uZSBhbHJlYWR5IG1hZGUuAAAAEXJlZ2lzdGVyX3ZlcmlmaWVyAAAAAAAAAwAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAAAAAAxwcm9vZl9zeXN0ZW0AAAARAAAAAAAAABF2ZXJpZmllcl9jb250cmFjdAAAAAAAABMAAAABAAAD6QAAAAIAAAAD",
        "AAAAAAAAAHdMZXRzIGEgY29tcHJvbWlzZWQgb3IgcmV0aXJlZCB2ZXJpZmllciBiZSBwdWxsZWQgd2l0aG91dCBldmVyIGFkZGluZyBhbgppbXBsaWNpdCBhY2NlcHQgcGF0aCBlbHNld2hlcmUgaW4gdmVyaWZ5X3Byb29mLgAAAAATZGVyZWdpc3Rlcl92ZXJpZmllcgAAAAACAAAAAAAAAAVhZG1pbgAAAAAAABMAAAAAAAAADHByb29mX3N5c3RlbQAAABEAAAABAAAD6QAAAAIAAAAD",
        "AAAABQAAAAAAAAAAAAAADEFkbWluQ2hhbmdlZAAAAAEAAAANYWRtaW5fY2hhbmdlZAAAAAAAAAIAAAAAAAAACW5ld19hZG1pbgAAAAAAABMAAAABAAAAAAAAAAlvbGRfYWRtaW4AAAAAAAATAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAADUFkbWluUHJvcG9zZWQAAAAAAAABAAAADmFkbWluX3Byb3Bvc2VkAAAAAAACAAAAAAAAAA5wcm9wb3NlZF9hZG1pbgAAAAAAEwAAAAEAAAAAAAAABWFkbWluAAAAAAAAEwAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAADVByb29mVmVyaWZpZWQAAAAAAAABAAAADnByb29mX3ZlcmlmaWVkAAAAAAACAAAAAAAAAAxwcm9vZl9zeXN0ZW0AAAARAAAAAQAAAAAAAAANc3VibWlzc2lvbl9pZAAAAAAAAAYAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAElZlcmlmaWVyUmVnaXN0ZXJlZAAAAAAAAQAAABN2ZXJpZmllcl9yZWdpc3RlcmVkAAAAAAIAAAAAAAAADHByb29mX3N5c3RlbQAAABEAAAABAAAAAAAAABF2ZXJpZmllcl9jb250cmFjdAAAAAAAABMAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAFFZlcmlmaWVyRGVyZWdpc3RlcmVkAAAAAQAAABV2ZXJpZmllcl9kZXJlZ2lzdGVyZWQAAAAAAAABAAAAAAAAAAxwcm9vZl9zeXN0ZW0AAAARAAAAAQAAAAI=",
        "AAAAAgAAAAAAAAAAAAAAB1ZlcmRpY3QAAAAABQAAAAAAAAAAAAAAB1BlbmRpbmcAAAAAAAAAAAAAAAAIVmVyaWZpZWQAAAAAAAAAAAAAAAhEaXNwdXRlZAAAAAAAAAAAAAAAB1NsYXNoZWQAAAAAAAAAAAAAAAARRXhwaXJlZFVudmVyaWZpZWQAAAA=",
        "AAAAAgAAALhUaGUgc2hhcGUgb2YgdGFzayBhIHN1Ym1pc3Npb24gY2xhaW1zIHRvIGhhdmUgY29tcGxldGVkLgpgVW52ZXJpZmlhYmxlYCBpcyByZXNlcnZlZDogYEVzY3Jvd0dhdGU6OnN1Ym1pdGAgcmVqZWN0cyBpdCB3aXRoCmBFcnJvcjo6SW52YWxpZFRhc2tUeXBlYCwgc28gbm8gc3VibWlzc2lvbiBjYW4gY2FycnkgaXQgdG9kYXkuAAAAAAAAAAhUYXNrVHlwZQAAAAMAAAAAAAAAAAAAAA1EZXRlcm1pbmlzdGljAAAAAAAAAAAAAAAAAAAJUmV0cmlldmFsAAAAAAAAAAAAAAAAAAAMVW52ZXJpZmlhYmxl",
        "AAAAAgAAAAAAAAAAAAAAClJlc29sdXRpb24AAAAAAAQAAAAAAAAAAAAAAAROb25lAAAAAAAAAAAAAAAGVXBoZWxkAAAAAAAAAAAAAAAAAAhSZWplY3RlZAAAAAAAAAB6Tm9ib2R5IHJlc29sdmVkIHRoZSBjaGFsbGVuZ2UgYmVmb3JlIGl0IGxhcHNlZCwgYW5kIGJvdGggYm9uZHMgd2VudApiYWNrLiBXcml0dGVuIGJ5IGBmaW5hbGl6ZWAsIG5ldmVyIGNob3NlbiBieSBhIGNhbGxlci4AAAAAAAdFeHBpcmVkAA==",
        "AAAAAQAAAF9PbmUgcmUtZXhlY3V0b3IncyB2b3RlIG9uIG9uZSBzdWJtaXNzaW9uLCBhcyBgRXNjcm93R2F0ZTo6Z2V0X3ZvdGVgIHJlYWRzCml0IGJhY2sgZnJvbSBzdG9yYWdlLgAAAAAAAAAAClZvdGVSZWNvcmQAAAAAAAUAAABDSG93IGl0IHZvdGVkOiBgdHJ1ZWAgaWYgaXRzIHJlcGxheSBtYXRjaGVkIHRoZSBjbGFpbWVkIG91dHB1dCBoYXNoLgAAAAAHbWF0Y2hlZAAAAAABAAAAOkl0cyBhdHRlc3RhdGlvbiBsb2NrIG9uIHRoaXMgc3VibWlzc2lvbiBoYXMgYmVlbiByZWxlYXNlZC4AAAAAAAhyZWxlYXNlZAAAAAEAAAA5VGhlIHZvdGVyIHJld2FyZCBpdCBoYXMgZHJhd24gZm9yIHRoaXMgc3VibWlzc2lvbiBzbyBmYXIuAAAAAAAAC3Jld2FyZF9wYWlkAAAAAAsAAAAzSXQgd2FzIHNsYXNoZWQgZm9yIGEgd3Jvbmcgdm90ZSBvbiB0aGlzIHN1Ym1pc3Npb24uAAAAAAdzbGFzaGVkAAAAAAEAAACMVGhlIHN0YWtlIGl0cyB2b3RlIHdhcyB0YWxsaWVkIHdpdGgsIGZpeGVkIHdoZW4gaXQgdm90ZWQuIEEgcmV3YXJkIGlzCnNoYXJlZCBieSB0aGlzIHdlaWdodCwgYW5kIGEgbGF0ZXIgc2xhc2ggb3IgdG9wLXVwIGRvZXMgbm90IGNoYW5nZSBpdC4AAAAGd2VpZ2h0AAAAAAAL",
        "AAAAAQAAAAAAAAAAAAAADENvbmZpZ1JlY29yZAAAAAwAAAA5TWluaW11bSBhZ2VudCBib25kIGFzIGJwcyBvZiBlc2Nyb3dfdmFsdWUsIGUuZy4gNTAwID0gNSUuAAAAAAAAEmFnZW50X2JvbmRfbWluX2JwcwAAAAAABAAAAC9NaW5pbXVtIGNoYWxsZW5nZXIgYm9uZCBhcyBicHMgb2YgZXNjcm93X3ZhbHVlLgAAAAAXY2hhbGxlbmdlcl9ib25kX21pbl9icHMAAAAABAAAAAAAAAAPbWluX3N0YWtlX2Zsb29yAAAAAAsAAAAAAAAAFnF1b3J1bV9taW5fcmVleGVjdXRvcnMAAAAAAAQAAABRQmFzaXMgcG9pbnRzLCBtdXN0IGJlIGluIFs1MTAwLCAxMDAwMF0g4oCUIGJvdW5kcyBlbmZvcmNlZCBhdCB1cGRhdGVfY29uZmlnIHRpbWUuAAAAAAAAGHF1b3J1bV9zdXBlcm1ham9yaXR5X2JwcwAAAAQAAAClV2hlbiB0cnVlLCBvbmx5IHJlLWV4ZWN1dG9ycyB0aGUgYWRtaW4gaGFzIGFwcHJvdmVkIG1heSBhdHRlc3QuIE1lYW50CmZvciBuZXR3b3JrcyB3aGVyZSBzdGFrZSBpcyBmcmVlICh0ZXN0bmV0KSwgd2hlcmUgYW4gb3BlbiB2b3RlciBzZXQKY2FuIGJlIGNhcHR1cmVkIGF0IG5vIGNvc3QuAAAAAAAAFHJlZXhlY3V0b3JfYWxsb3dsaXN0AAAAAQAAALxTaGFyZSBvZiBhIHdyb25nLXNpZGUgcmUtZXhlY3V0b3IncyBzdGFrZSBmb3JmZWl0ZWQgd2hlbiBhIGJvbmRlZApjb25zZW5zdXMgcHJvdmVzIHRoZWlyIHZvdGUgd3JvbmcuIFNldCBvbi1jaGFpbiBzbyB0aGUgYW1vdW50IGlzIG5ldmVyCmEgY2FsbGVyJ3MgY2hvaWNlOyAwIGRpc2FibGVzIHJlLWV4ZWN1dG9yIHNsYXNoaW5nLgAAABRyZWV4ZWN1dG9yX3NsYXNoX2JwcwAAAAQAAADBU2hhcmUgb2YgYSBzbGFzaGVkIGFtb3VudCB0aGF0IGdvZXMgdG8gdGhlIHByZXZhaWxpbmcgY2hhbGxlbmdlcjsgdGhlCnJlbWFpbmRlciBnb2VzIHRvIHRoZSB0cmVhc3VyeS4gRml4ZWQgaW4gcHJhY3RpY2Ug4oCUCnRyZWF0ZWQgYXMgZWZmZWN0aXZlbHkgaW1tdXRhYmxlIGdvdmVybmFuY2UsIG5vdCBhIHBlci1kaXNwdXRlIGxldmVyLgAAAAAAABpzbGFzaF9zcGxpdF9jaGFsbGVuZ2VyX2JwcwAAAAAABAAAARZTaGFyZSBvZiBldmVyeSBhbW91bnQgZm9yZmVpdGVkIG9uIGEgY29uc2Vuc3VzIHZlcmRpY3QgKGFuIGFnZW50J3MKYm9uZCwgYSBsb3NpbmcgY2hhbGxlbmdlcidzIGJvbmQsIGEgd3Jvbmcgdm90ZXIncyBzbGFzaCkgdGhhdCBpcyBzZXQKYXNpZGUgZm9yIHRoZSByZS1leGVjdXRvcnMgd2hvIHZvdGVkIG9uIHRoZSB3aW5uaW5nIHNpZGUuIFRvZ2V0aGVyCndpdGggc2xhc2hfc3BsaXRfY2hhbGxlbmdlcl9icHMgaXQgbWF5IG5vdCBleGNlZWQgMTAwMDA7IDAgcGF5cyBubwpyZXdhcmRzLgAAAAAAEHZvdGVyX3Jld2FyZF9icHMAAAAEAAAAAAAAABN3aW5kb3dfdGllcl9sYXJnZV9zAAAAAAYAAAA+ZXNjcm93X3ZhbHVlIHN0cmljdGx5IGJlbG93IHRoaXMgdXNlcyB0aGUgInNtYWxsIiB3aW5kb3cgdGllci4AAAAAABl3aW5kb3dfdGllcl9zbWFsbF9jZWlsaW5nAAAAAAAACwAAAAAAAAATd2luZG93X3RpZXJfc21hbGxfcwAAAAAG",
        "AAAAAQAAAAAAAAAAAAAADlJlZXhlY3V0b3JJbmZvAAAAAAAFAAAAAAAAAAZhY3RpdmUAAAAAAAEAAAB8U2V0IGJ5IHRoZSBhZG1pbiB0aHJvdWdoIEVzY3Jvd0dhdGU6OnNldF9yZWV4ZWN1dG9yX2FwcHJvdmVkLiBPbmx5CmNvbnN1bHRlZCB3aGlsZSBDb25maWdSZWNvcmQ6OnJlZXhlY3V0b3JfYWxsb3dsaXN0IGlzIG9uLgAAAAhhcHByb3ZlZAAAAAEAAAAAAAAACWpvaW5lZF9hdAAAAAAAAAYAAAD1Q291bnQgb2YgYXR0ZXN0YXRpb25zIHRoaXMgcmVleGVjdXRvciBoYXMgbWFkZSBvbiBzdWJtaXNzaW9ucyB0aGF0IGFyZQpub3QgeWV0IGZpbmFsaXplZC9yZXNvbHZlZC4gU3Rha2UgY2Fubm90IGJlIHdpdGhkcmF3biBiZWxvdwptaW5fc3Rha2VfZmxvb3Igd2hpbGUgdGhpcyBpcyBub256ZXJvIOKAlCBzZWUgRXNjcm93R2F0ZTo6d2l0aGRyYXdfc3Rha2UKYW5kIEVzY3Jvd0dhdGU6OnJlbGVhc2VfYXR0ZXN0YXRpb25fbG9jay4AAAAAAAARb3Blbl9hdHRlc3RhdGlvbnMAAAAAAAAEAAAAAAAAAAxzdGFrZV9hbW91bnQAAAAL",
        "AAAAAQAAAAAAAAAAAAAAD0NoYWxsZW5nZVJlY29yZAAAAAAFAAAAAAAAAARib25kAAAACwAAAAAAAAAKY2hhbGxlbmdlcgAAAAAAEwAAAAAAAAAJb3BlbmVkX2F0AAAAAAAABgAAAAAAAAAKcmVzb2x1dGlvbgAAAAAH0AAAAApSZXNvbHV0aW9uAAAAAAAAAAAAEXJlc29sdXRpb25fbWV0aG9kAAAAAAAH0AAAABBSZXNvbHV0aW9uTWV0aG9k",
        "AAAAAgAAA+1gTWFudWFsUmV2aWV3YCBpcyBkZWxpYmVyYXRlbHkgTk9UIGEgdmFyaWFudCBoZXJlLiBPbi1jaGFpbiByZXNvbHV0aW9uIG11c3QgYmUKZGVyaXZhYmxlIGZyb20gYWxyZWFkeS1jb21taXR0ZWQgc3RhdGUgKGF0dGVzdGF0aW9uIHRhbGxpZXMgb3IgYSByZWdpc3RlcmVkClpLIHZlcmlmaWVyJ3MgYm9vbGVhbiByZXN1bHQpIHdpdGggemVybyBhZG1pbi1kaXNjcmV0aW9uYXJ5IHBhdGhzLiBBCmNoYWxsZW5nZSB0aGF0IGNhbm5vdCBiZSByZXNvbHZlZCBleHBpcmVzIG9uLWNoYWluIGFzIGBFeHBpcmVkVW52ZXJpZmllZGAuCgpgTm9uZWAgKHJhdGhlciB0aGFuIHdyYXBwaW5nIHRoaXMgaW4gYE9wdGlvbjxSZXNvbHV0aW9uTWV0aG9kPmAgb24gdGhlCmNvbnRhaW5pbmcgc3RydWN0cykgaXMgYSBkZWxpYmVyYXRlIHNvcm9iYW4tc2RrIGNvbnRyYWN0dHlwZSB3b3JrYXJvdW5kOgpgT3B0aW9uPEN1c3RvbUVudW0+YCBmaWVsZHMgZmFpbCB0byBkZXJpdmUgdGhlaXIgU2NWYWwgY29udmVyc2lvbiBpbgpzb3JvYmFuLXNkayAyNydzICNbY29udHJhY3R0eXBlXSBtYWNybyBmb3Igc2ltcGxlIChkYXRhLWxlc3MpIGVudW1zLCBzbyBhCmRlZGljYXRlZCBgTm9uZWAgdmFyaWFudCBpcyB1c2VkIGFzIHRoZSAibm90IHlldCBzZXQiIHNlbnRpbmVsIGluc3RlYWQuCgpgV2luZG93RWxhcHNlZGAgbWFya3MgYSB2ZXJkaWN0IG5vYm9keSBhY3R1YWxseSBlc3RhYmxpc2hlZDogdGhlIHdpbmRvdwpjbG9zZWQgd2l0aG91dCBhIGJvbmRlZCBjb25zZW5zdXMuIEl0IGlzIGtlcHQgZGlzdGluY3QgZnJvbQpgUmVleGVjdXRpb25Db25zZW5zdXNgIHNvIGEgc3VibWlzc2lvbiB0aGF0IHdhcyBuZXZlciByZXBsYXllZCB0byBxdW9ydW0KY2FuIG5ldmVyIGJlIHByZXNlbnRlZCBhcyBvbmUgdGhhdCB3YXMsIGFuZCBzbyBub2JvZHkgaXMgc2xhc2hlZCBmb3IgaXQuCgpgWmtQcm9vZmAgaXMgcmVzZXJ2ZWQgZm9yIFBoYXNlIDIuIE5vIGVudHJ5cG9pbnQgYWNjZXB0cyBpdCB0b2RheS4AAAAAAAAAAAAAEFJlc29sdXRpb25NZXRob2QAAAAEAAAAAAAAAAAAAAAETm9uZQAAAAAAAAAAAAAAFFJlZXhlY3V0aW9uQ29uc2Vuc3VzAAAAAAAAAAAAAAAHWmtQcm9vZgAAAAAAAAAAAAAAAA1XaW5kb3dFbGFwc2VkAAAA",
        "AAAAAQAAAAAAAAAAAAAAEFN1Ym1pc3Npb25SZWNvcmQAAAAXAAAAAAAAAAVhZ2VudAAAAAAAABMAAAAAAAAAC2JvbmRfYW1vdW50AAAAAAsAAAAAAAAAFWJvbmRlZF93ZWlnaHRfbWF0Y2hlZAAAAAAAAAsAAAAAAAAAGGJvbmRlZF93ZWlnaHRfbWlzbWF0Y2hlZAAAAAsAAAAAAAAAG2NmZ19jaGFsbGVuZ2VyX2JvbmRfbWluX2JwcwAAAAAEAAAAAAAAABpjZmdfcXVvcnVtX21pbl9yZWV4ZWN1dG9ycwAAAAAABAAAAAAAAAAcY2ZnX3F1b3J1bV9zdXBlcm1ham9yaXR5X2JwcwAAAAQAAAAAAAAAGGNmZ19yZWV4ZWN1dG9yX3NsYXNoX2JwcwAAAAQAAAAAAAAAHmNmZ19zbGFzaF9zcGxpdF9jaGFsbGVuZ2VyX2JwcwAAAAAABAAAAAAAAAAUY2ZnX3ZvdGVyX3Jld2FyZF9icHMAAAAEAAAAAAAAABJjaGFsbGVuZ2Vfd2luZG93X3MAAAAAAAYAAAAAAAAAE2NsYWltZWRfb3V0cHV0X2hhc2gAAAAD7gAAACAAAAAAAAAACmVzY3Jvd19yZWYAAAAAA+4AAAAgAAAAAAAAAAxlc2Nyb3dfdmFsdWUAAAALAAAAAAAAAAlmaW5hbGl6ZWQAAAAAAAABAAAAAAAAAAJpZAAAAAAABgAAAAAAAAAKaW5wdXRfaGFzaAAAAAAD7gAAACAAAAAAAAAAC21hdGNoX3ZvdGVzAAAAAAQAAAAAAAAADm1pc21hdGNoX3ZvdGVzAAAAAAAEAAAAAAAAABFyZXNvbHV0aW9uX21ldGhvZAAAAAAAB9AAAAAQUmVzb2x1dGlvbk1ldGhvZAAAAAAAAAAMc3VibWl0dGVkX2F0AAAABgAAAAAAAAAJdGFza190eXBlAAAAAAAH0AAAAAhUYXNrVHlwZQAAAAAAAAAHdmVyZGljdAAAAAfQAAAAB1ZlcmRpY3QA",
        "AAAABAAAAAAAAAAAAAAABUVycm9yAAAAAAAANAAAAFVSZXNlcnZlZDogbm90IHJldHVybmVkIGJ5IGFueSBlbnRyeXBvaW50IChlYWNoIGNvbnN0cnVjdG9yIHJ1bnMgb25jZSwgYXQgZGVwbG95bWVudCkuAAAAAAAAEkFscmVhZHlJbml0aWFsaXplZAAAAAAAAQAAAK5BIHZhbHVlIGEgY29uc3RydWN0b3Igc3RvcmVzIGlzIG1pc3NpbmcgKEVzY3Jvd0dhdGUncyBhZG1pbiwgY29uZmlnLCBib25kIGFzc2V0IG9yIHRyZWFzdXJ5LAp0aGUgcmVnaXN0cnkncyBhZG1pbiwgdGhlIG1hcmtldHBsYWNlJ3MgZ2F0ZSksIGZyb20gYW55IGVudHJ5cG9pbnQgdGhhdCByZWFkcyBpdC4AAAAAAA5Ob3RJbml0aWFsaXplZAAAAAAAAgAAALNOb3QgdGhlIHN0b3JlZCBhZG1pbjogRXNjcm93R2F0ZSBgdXBkYXRlX2NvbmZpZ2AsIGBzZXRfcmVleGVjdXRvcl9hcHByb3ZlZGAsCmBwcm9wb3NlX2FkbWluYCwgYHNldF90cmVhc3VyeWA7IHJlZ2lzdHJ5IGByZWdpc3Rlcl92ZXJpZmllcmAsIGBkZXJlZ2lzdGVyX3ZlcmlmaWVyYCwKYHByb3Bvc2VfYWRtaW5gLgAAAAAITm90QWRtaW4AAAADAAAArkVzY3Jvd0dhdGUncyBjb25zdHJ1Y3RvciBhbmQgYHVwZGF0ZV9jb25maWdgOiBhIGBDb25maWdSZWNvcmRgIGZpZWxkIGlzIG91dCBvZiByYW5nZSAoYSBicHMKb3ZlciAxMCwwMDAgb3IgYSByZXF1aXJlZCBvbmUgemVybywgYSBtaW5pbXVtIG5vdCBtZXQsIHdpbmRvdyB0aWVycyBvdXQgb2Ygb3JkZXIpLgAAAAAADUludmFsaWRDb25maWcAAAAAAAAEAAAAoENoZWNrZWQgYXJpdGhtZXRpYyBvbiBhbiBhbW91bnQsIHNoYXJlIG9yIHZvdGUgd2VpZ2h0IG92ZXJmbG93ZWQsIGluIGFueSBFc2Nyb3dHYXRlCmVudHJ5cG9pbnQgdGhhdCBjaGFuZ2VzIHN0YXRlIG90aGVyIHRoYW4gdGhlIGNvbnN0cnVjdG9yIGFuZCB0aGUgYWRtaW4gb25lcy4AAAAIT3ZlcmZsb3cAAAAFAAAAskFuIGFtb3VudCBpcyB6ZXJvIG9yIG5lZ2F0aXZlOiBFc2Nyb3dHYXRlIGByZWdpc3Rlcl9yZWV4ZWN1dG9yYCBhbmQgYHdpdGhkcmF3X3N0YWtlYCwgdGhlCm1hcmtldHBsYWNlJ3MgYGNyZWF0ZV9lc2Nyb3dgLiBgd2l0aGRyYXdfc3Rha2VgIGFsc28gcmV0dXJucyBpdCBmb3IgbW9yZSB0aGFuIGlzIHN0YWtlZC4AAAAAAA1JbnZhbGlkQW1vdW50AAAAAAAABgAAAFNgYWNjZXB0X2FkbWluYCB3aXRoIG5vIGFkbWluIHRyYW5zZmVyIHByb3Bvc2VkIChFc2Nyb3dHYXRlIGFuZCBaa1ZlcmlmaWVyUmVnaXN0cnkpLgAAAAAOTm9QZW5kaW5nQWRtaW4AAAAAAAcAAABfYGFjY2VwdF9hZG1pbmAgYnkgYW4gYWRkcmVzcyBvdGhlciB0aGFuIHRoZSBwcm9wb3NlZCBhZG1pbiAoRXNjcm93R2F0ZSBhbmQKWmtWZXJpZmllclJlZ2lzdHJ5KS4AAAAAD05vdFBlbmRpbmdBZG1pbgAAAAAIAAAA0E5vIHN1Y2ggc3VibWlzc2lvbjogRXNjcm93R2F0ZSBlbnRyeXBvaW50cyB0YWtpbmcgYSBgc3VibWlzc2lvbl9pZGAgKG5vdCB0aGUgZ2V0dGVycykuIFRoZQptYXJrZXRwbGFjZTogYW4gdW5rbm93biBlc2Nyb3cgaWQsIG9yIGluIGByZWxlYXNlYCBhIHN1Ym1pc3Npb24gdGhlIGdhdGUgbGFja3Mgb3IgdGhhdCBuYW1lcwphbm90aGVyIGFnZW50IG9yIGVzY3Jvdy4AAAASU3VibWlzc2lvbk5vdEZvdW5kAAAAAAAKAAAAhkEgYm9uZCBpcyB6ZXJvIG9yIGJlbG93IGl0cyBtaW5pbXVtIHNoYXJlIG9mIGBlc2Nyb3dfdmFsdWVgOiB0aGUgYWdlbnQncyBpbiBFc2Nyb3dHYXRlCmBzdWJtaXRgLCB0aGUgY2hhbGxlbmdlcidzIGluIGBvcGVuX2NoYWxsZW5nZWAuAAAAAAAKQm9uZFRvb0xvdwAAAAAACwAAADJFc2Nyb3dHYXRlIGBzdWJtaXRgIHdpdGggYFRhc2tUeXBlOjpVbnZlcmlmaWFibGVgLgAAAAAAD0ludmFsaWRUYXNrVHlwZQAAAAAMAAAAm2Blc2Nyb3dfdmFsdWVgIGlzIHplcm8gb3IgbmVnYXRpdmUgKEVzY3Jvd0dhdGUgYHN1Ym1pdGAsIHRoZSBtYXJrZXRwbGFjZSdzIGBjcmVhdGVfZXNjcm93YCksCm9yLCBpbiB0aGUgbWFya2V0cGxhY2UncyBgcmVsZWFzZWAsIGRpZmZlcnMgZnJvbSB0aGUgZXNjcm93J3MuAAAAABJJbnZhbGlkRXNjcm93VmFsdWUAAAAAAA0AAAAxRXNjcm93R2F0ZSBgc3VibWl0YCB3aXRoIGFuIGFsbC16ZXJvIG91dHB1dCBoYXNoLgAAAAAAABFJbnZhbGlkT3V0cHV0SGFzaAAAAAAAAA4AAACxTm90IGEgcmVnaXN0ZXJlZCByZS1leGVjdXRvcjogRXNjcm93R2F0ZSBgc2V0X3JlZXhlY3V0b3JfYXBwcm92ZWRgLCBgd2l0aGRyYXdfc3Rha2VgLApgcmVsZWFzZV9hdHRlc3RhdGlvbl9sb2NrYCwgYHNsYXNoYDsgYGF0dGVzdF9yZXBsYXlgIGFsc28gd2hlbiBpbmFjdGl2ZSBvciBiZWxvdyB0aGUgZmxvb3IuAAAAAAAAE1JlZXhlY3V0b3JOb3RBY3RpdmUAAAAAFAAAAClSZXNlcnZlZDogbm90IHJldHVybmVkIGJ5IGFueSBlbnRyeXBvaW50LgAAAAAAAA9TdGFrZUJlbG93Rmxvb3IAAAAAFQAAAGJFc2Nyb3dHYXRlIGB3aXRoZHJhd19zdGFrZWAgd2hpbGUgdGhlIHJlLWV4ZWN1dG9yIGhhcyBhdHRlc3RhdGlvbnMgd2hvc2UgbG9jayBpcyBub3QgeWV0CnJlbGVhc2VkLgAAAAAAHFN0YWtlTG9ja2VkQnlPcGVuQXR0ZXN0YXRpb24AAAAWAAAAVkVzY3Jvd0dhdGUgYGF0dGVzdF9yZXBsYXlgIGJ5IGEgcmUtZXhlY3V0b3IgdGhhdCBoYXMgYWxyZWFkeSB2b3RlZCBvbiB0aGlzIHN1Ym1pc3Npb24uAAAAAAAPQWxyZWFkeUF0dGVzdGVkAAAAABcAAAApUmVzZXJ2ZWQ6IG5vdCByZXR1cm5lZCBieSBhbnkgZW50cnlwb2ludC4AAAAAAAAbUmVleGVjdXRvckFscmVhZHlSZWdpc3RlcmVkAAAAABgAAAB0RXNjcm93R2F0ZSBgcmVsZWFzZV9hdHRlc3RhdGlvbl9sb2NrYCBvciBgc2xhc2hgIHdoZW4gdGhlIHJlLWV4ZWN1dG9yJ3MgbG9jayBvbiB0aGlzCnN1Ym1pc3Npb24gaXMgYWxyZWFkeSByZWxlYXNlZC4AAAAaQXR0ZXN0YXRpb25BbHJlYWR5UmVsZWFzZWQAAAAAABkAAABqVGhlIHN1Ym1pc3Npb24gaXMgbm90IGZpbmFsaXplZCB5ZXQ6IEVzY3Jvd0dhdGUgYHJlbGVhc2VfYXR0ZXN0YXRpb25fbG9ja2AsIGBzbGFzaGAsCmBjbGFpbV92b3Rlcl9yZXdhcmRgLgAAAAAAFlN1Ym1pc3Npb25Ob3RGaW5hbGl6ZWQAAAAAABoAAABiRXNjcm93R2F0ZSBgYXR0ZXN0X3JlcGxheWAgd2hpbGUgYHJlZXhlY3V0b3JfYWxsb3dsaXN0YCBpcyBvbiBhbmQgdGhlIHJlLWV4ZWN1dG9yIGlzIG5vdAphcHByb3ZlZC4AAAAAABVSZWV4ZWN1dG9yTm90QXBwcm92ZWQAAAAAAAAbAAAAb0VzY3Jvd0dhdGUgYGF0dGVzdF9yZXBsYXlgIHdob3NlIGBtYXRjaGVkYCBkaXNhZ3JlZXMgd2l0aCB3aGV0aGVyIGBvdXRwdXRfaGFzaGAgZXF1YWxzIHRoZQpjbGFpbWVkIG91dHB1dCBoYXNoLgAAAAATVm90ZUNvbnRyYWRpY3RzSGFzaAAAAAAcAAAAOUVzY3Jvd0dhdGUgYGF0dGVzdF9yZXBsYXlgIGJ5IHRoZSBzdWJtaXNzaW9uJ3Mgb3duIGFnZW50LgAAAAAAABFBZ2VudENhbm5vdEF0dGVzdAAAAAAAAB0AAABJRXNjcm93R2F0ZSBgb3Blbl9jaGFsbGVuZ2VgIG9uIGEgc3VibWlzc2lvbiB0aGF0IGFscmVhZHkgaGFzIGEgY2hhbGxlbmdlLgAAAAAAABRDaGFsbGVuZ2VBbHJlYWR5T3BlbgAAAB4AAABBRXNjcm93R2F0ZSBgcmVzb2x2ZV9jaGFsbGVuZ2VgIG9uIGEgc3VibWlzc2lvbiB3aXRoIG5vIGNoYWxsZW5nZS4AAAAAAAARQ2hhbGxlbmdlTm90Rm91bmQAAAAAAAAfAAAAslRvbyBsYXRlLCBpbiB0d28gc2l0dWF0aW9uczogdGhlIHN1Ym1pc3Npb24gaXMgZmluYWxpemVkIChFc2Nyb3dHYXRlIGBhdHRlc3RfcmVwbGF5YCwKYG9wZW5fY2hhbGxlbmdlYCkgb3IgaXRzIHdpbmRvdyBpcyBvdmVyIChgb3Blbl9jaGFsbGVuZ2VgOyBgYXR0ZXN0X3JlcGxheWAgaWYgdW5jaGFsbGVuZ2VkKS4AAAAAABVDaGFsbGVuZ2VXaW5kb3dDbG9zZWQAAAAAAAAgAAAAXUV4YW1wbGVNYXJrZXRwbGFjZUVzY3JvdyBgcmVsZWFzZWAgd2hpbGUgdGhlIGdhdGUncyB2ZXJkaWN0IGlzIHN0aWxsIGBQZW5kaW5nYCBvcgpgRGlzcHV0ZWRgLgAAAAAAABlDaGFsbGVuZ2VXaW5kb3dOb3RFbGFwc2VkAAAAAAAAIQAAAClSZXNlcnZlZDogbm90IHJldHVybmVkIGJ5IGFueSBlbnRyeXBvaW50LgAAAAAAABVOb1VucmVzb2x2ZWRDaGFsbGVuZ2UAAAAAAAAiAAAAR0VzY3Jvd0dhdGUgYHJlc29sdmVfY2hhbGxlbmdlYCBvbiBhIGNoYWxsZW5nZSB0aGF0IGlzIGFscmVhZHkgcmVzb2x2ZWQuAAAAABhDaGFsbGVuZ2VBbHJlYWR5UmVzb2x2ZWQAAAAjAAAAOkVzY3Jvd0dhdGUgYG9wZW5fY2hhbGxlbmdlYCBieSB0aGUgc3VibWlzc2lvbidzIG93biBhZ2VudC4AAAAAABRBZ2VudENhbm5vdENoYWxsZW5nZQAAACQAAABeRXhhbXBsZU1hcmtldHBsYWNlRXNjcm93IGBjcmVhdGVfZXNjcm93YCB3aXRoIGEgZGVhZGxpbmUgYXQgb3IgYmVmb3JlIHRoZSBjdXJyZW50IGxlZGdlcgp0aW1lLgAAAAAAEURlYWRsaW5lSW5UaGVQYXN0AAAAAAAAJQAAAF1FeGFtcGxlTWFya2V0cGxhY2VFc2Nyb3cgYHJlZnVuZF9leHBpcmVkYCBiZWZvcmUgdGhlIGVzY3JvdydzIGRlYWRsaW5lIHBsdXMgaXRzIGdyYWNlCnBlcmlvZC4AAAAAAAASRGVhZGxpbmVOb3RFbGFwc2VkAAAAAAAmAAAAVEV4YW1wbGVNYXJrZXRwbGFjZUVzY3JvdyBgcmVmdW5kX2V4cGlyZWRgIG9uIGFuIGVzY3JvdyBhbHJlYWR5IHBhaWQgb3V0IG9yIHJlZnVuZGVkLgAAAA9BbHJlYWR5UmVsZWFzZWQAAAAAJwAAAClSZXNlcnZlZDogbm90IHJldHVybmVkIGJ5IGFueSBlbnRyeXBvaW50LgAAAAAAABNOb3RVcGhlbGRSZXNvbHV0aW9uAAAAACgAAABHRXNjcm93R2F0ZSBgc2xhc2hgIG9mIGEgcmUtZXhlY3V0b3IgYWxyZWFkeSBzbGFzaGVkIG9uIHRoaXMgc3VibWlzc2lvbi4AAAAADkFscmVhZHlTbGFzaGVkAAAAAAApAAAAp05vdCBzbGFzaGFibGUsIGluIHR3byBzaXR1YXRpb25zOiB0aGUgcmUtZXhlY3V0b3IgbmV2ZXIgdm90ZWQgb24gdGhpcyBzdWJtaXNzaW9uIChFc2Nyb3dHYXRlCmBzbGFzaGAsIGByZWxlYXNlX2F0dGVzdGF0aW9uX2xvY2tgKSwgb3Igdm90ZWQgd2l0aCB0aGUgb3V0Y29tZSAoYHNsYXNoYCkuAAAAABNQYXJ0eU5vdE9uV3JvbmdTaWRlAAAAACoAAABhRXNjcm93R2F0ZSBgcmVzb2x2ZV9jaGFsbGVuZ2VgIGJ5IHJlLWV4ZWN1dGlvbiBjb25zZW5zdXMgd2hlbiBubyBib25kZWQgc3VwZXJtYWpvcml0eSBoYXMKZm9ybWVkLgAAAAAAABVJbnN1ZmZpY2llbnRDb25zZW5zdXMAAAAAAAAsAAAAZkVzY3Jvd0dhdGUgYHJlc29sdmVfY2hhbGxlbmdlYCB3aXRoIGEgbWV0aG9kIG90aGVyIHRoYW4gYFJlZXhlY3V0aW9uQ29uc2Vuc3VzYCAodjEgcmVmdXNlcwpgWmtQcm9vZmApLgAAAAAAF0ludmFsaWRSZXNvbHV0aW9uTWV0aG9kAAAAAC0AAAB6RXNjcm93R2F0ZSBgc2xhc2hgIHdoZW4gdGhlIHZlcmRpY3QgaGFzIG5vIHdyb25nIHNpZGUgKG5laXRoZXIgYFZlcmlmaWVkYCBub3IgYFNsYXNoZWRgKSwgb3IKdGhlIHNsYXNoIHdvdWxkIHRha2Ugbm90aGluZy4AAAAAAAxOb3RTbGFzaGFibGUAAAAuAAAAVEVzY3Jvd0dhdGUgYG9wZW5fY2hhbGxlbmdlYCBhZnRlciB0aGUgcmUtZXhlY3V0b3JzIGhhdmUgYWxyZWFkeSByZWFjaGVkIGEgY29uc2Vuc3VzLgAAABdDb25zZW5zdXNBbHJlYWR5UmVhY2hlZAAAAAAvAAAAX1prVmVyaWZpZXJSZWdpc3RyeSBgZGVyZWdpc3Rlcl92ZXJpZmllcmAgb3IgYHZlcmlmeV9wcm9vZmAgZm9yIGEgcHJvb2Ygc3lzdGVtIHdpdGggbm8KdmVyaWZpZXIuAAAAABVWZXJpZmllck5vdFJlZ2lzdGVyZWQAAAAAAAAyAAAAT1prVmVyaWZpZXJSZWdpc3RyeSBgcmVnaXN0ZXJfdmVyaWZpZXJgIGZvciBhIHByb29mIHN5c3RlbSB0aGF0IGFscmVhZHkgaGFzIG9uZS4AAAAAGVZlcmlmaWVyQWxyZWFkeVJlZ2lzdGVyZWQAAAAAAAAzAAAAhFJlc2VydmVkIGZvciBwcm9vZiB2ZXJpZmljYXRpb246IG5vdCByZXR1cm5lZCBieSBhbnkgZW50cnlwb2ludCB5ZXQuIEVzY3Jvd0dhdGUgdjIgaXMgdG8KcmV0dXJuIGl0IGZvciBhIHByb29mIHRoZSB2ZXJpZmllciByZWplY3RzLgAAAA1Qcm9vZlJlamVjdGVkAAAAAAAANAAAAGpUaGUgZXNjcm93IHBpbnMgYW4gaW5wdXQgKGBpbnB1dF9oYXNoYCBvbiBgRXNjcm93UmVjb3JkYCksIGFuZCB0aGUKc3VibWlzc2lvbiB3YXMgbWFkZSBvbiBhIGRpZmZlcmVudCBvbmUuAAAAAAATRXNjcm93SW5wdXRNaXNtYXRjaAAAAAA9AAAAOmBzdWJtaXRgIG5hbWVzIGFuIGBpbWFnZV9pZGAgdGhlIGFkbWluIGhhcyBub3QgcmVnaXN0ZXJlZC4AAAAAABJJbWFnZU5vdFJlZ2lzdGVyZWQAAAAAAEYAAAAuQW4gYGltYWdlX2lkYCBpcyBnaXZlbiBmb3IgYSBgUmV0cmlldmFsYCB0YXNrLgAAAAAAFkltYWdlTm90QWxsb3dlZEZvclRhc2sAAAAAAEcAAABBQSBwcm9vZiBpcyBvZmZlcmVkIGZvciBhIHN1Ym1pc3Npb24gdGhhdCBjb21taXR0ZWQgbm8gYGltYWdlX2lkYC4AAAAAAAAQTm90UHJvb2ZFbGlnaWJsZQAAAEgAAAAxVGhlIGpvdXJuYWwgYnl0ZXMgaGF2ZSB0aGUgd3JvbmcgbGVuZ3RoIG9yIHNoYXBlLgAAAAAAABBKb3VybmFsTWFsZm9ybWVkAAAASQAAADtUaGUgam91cm5hbCdzIGZvcm1hdCB2ZXJzaW9uIGlzIG5vdCBvbmUgdGhlIGNvbnRyYWN0IGtub3dzLgAAAAAZSm91cm5hbFZlcnNpb25VbnN1cHBvcnRlZAAAAAAAAEoAAABEVGhlIGpvdXJuYWwncyBpbnB1dCBoYXNoIGRpZmZlcnMgZnJvbSB0aGUgc3VibWlzc2lvbidzIGBpbnB1dF9oYXNoYC4AAAAUSm91cm5hbElucHV0TWlzbWF0Y2gAAABLAAAAKFRoZSBhZG1pbiByZWdpc3RlcnMgYW4gYGltYWdlX2lkYCB0d2ljZS4AAAAWSW1hZ2VBbHJlYWR5UmVnaXN0ZXJlZAAAAAAATAAAAAAAAAAORXNjcm93Tm90Rm91bmQAAAAAADw=" ]),
      options
    )
  }
  public readonly fromJSON = {
    get_admin: this.txFromJSON<Option<string>>,
        accept_admin: this.txFromJSON<Result<void>>,
        get_verifier: this.txFromJSON<Option<string>>,
        verify_proof: this.txFromJSON<Result<boolean>>,
        is_registered: this.txFromJSON<boolean>,
        propose_admin: this.txFromJSON<Result<void>>,
        list_verifiers: this.txFromJSON<Array<string>>,
        get_pending_admin: this.txFromJSON<Option<string>>,
        register_verifier: this.txFromJSON<Result<void>>,
        deregister_verifier: this.txFromJSON<Result<void>>
  }
}
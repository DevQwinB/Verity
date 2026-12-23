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









export const Errors = {
  1: {message:"AlreadyInitialized"},
  2: {message:"NotInitialized"},
  3: {message:"NotAdmin"},
  4: {message:"InvalidConfig"},
  5: {message:"Overflow"},
  6: {message:"InvalidAmount"},
  7: {message:"NoPendingAdmin"},
  8: {message:"NotPendingAdmin"},
  10: {message:"SubmissionNotFound"},
  11: {message:"BondTooLow"},
  12: {message:"InvalidTaskType"},
  13: {message:"InvalidEscrowValue"},
  14: {message:"InvalidOutputHash"},
  20: {message:"ReexecutorNotActive"},
  21: {message:"StakeBelowFloor"},
  22: {message:"StakeLockedByOpenAttestation"},
  23: {message:"AlreadyAttested"},
  24: {message:"ReexecutorAlreadyRegistered"},
  25: {message:"AttestationAlreadyReleased"},
  26: {message:"SubmissionNotFinalized"},
  27: {message:"ReexecutorNotApproved"},
  28: {message:"VoteContradictsHash"},
  29: {message:"AgentCannotAttest"},
  30: {message:"ChallengeAlreadyOpen"},
  31: {message:"ChallengeNotFound"},
  32: {message:"ChallengeWindowClosed"},
  33: {message:"ChallengeWindowNotElapsed"},
  34: {message:"NoUnresolvedChallenge"},
  35: {message:"ChallengeAlreadyResolved"},
  36: {message:"AgentCannotChallenge"},
  37: {message:"DeadlineInThePast"},
  38: {message:"DeadlineNotElapsed"},
  39: {message:"AlreadyReleased"},
  40: {message:"NotUpheldResolution"},
  41: {message:"AlreadySlashed"},
  42: {message:"PartyNotOnWrongSide"},
  44: {message:"InsufficientConsensus"},
  45: {message:"InvalidResolutionMethod"},
  46: {message:"NotSlashable"},
  47: {message:"ConsensusAlreadyReached"},
  50: {message:"VerifierNotRegistered"},
  51: {message:"VerifierAlreadyRegistered"},
  52: {message:"ProofRejected"}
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
   * Construct and simulate a verify_proof transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * There is no code path here that returns `true` for an unregistered
   * proof system, for any input, including empty/garbage/malformed proof
   * bytes, or bytes valid for a different registered system — this is the
   * concrete mechanism behind invariant 4. If registered (Phase 2 only),
   * this performs a real cross-contract call into the registered verifier
   * and returns its boolean unmodified; the registry never fabricates a
   * result itself.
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
   * *exist*. EscrowGate does not consult this registry in Phase 1 — its
   * resolve_challenge rejects ZkProof outright — so registering a verifier
   * here cannot decide a dispute.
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
        "AAAAAAAAAGZTZWNvbmQgaGFsZjogdGhlIHByb3Bvc2VkIGFkZHJlc3MgdGFrZXMgdGhlIHJvbGUuIE9ubHkgdGhhdCBhZGRyZXNzCmNhbiBjYWxsIHRoaXMsIGFuZCBpdCBoYXMgdG8gc2lnbi4AAAAAAAxhY2NlcHRfYWRtaW4AAAABAAAAAAAAAAluZXdfYWRtaW4AAAAAAAATAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAa1UaGVyZSBpcyBubyBjb2RlIHBhdGggaGVyZSB0aGF0IHJldHVybnMgYHRydWVgIGZvciBhbiB1bnJlZ2lzdGVyZWQKcHJvb2Ygc3lzdGVtLCBmb3IgYW55IGlucHV0LCBpbmNsdWRpbmcgZW1wdHkvZ2FyYmFnZS9tYWxmb3JtZWQgcHJvb2YKYnl0ZXMsIG9yIGJ5dGVzIHZhbGlkIGZvciBhIGRpZmZlcmVudCByZWdpc3RlcmVkIHN5c3RlbSDigJQgdGhpcyBpcyB0aGUKY29uY3JldGUgbWVjaGFuaXNtIGJlaGluZCBpbnZhcmlhbnQgNC4gSWYgcmVnaXN0ZXJlZCAoUGhhc2UgMiBvbmx5KSwKdGhpcyBwZXJmb3JtcyBhIHJlYWwgY3Jvc3MtY29udHJhY3QgY2FsbCBpbnRvIHRoZSByZWdpc3RlcmVkIHZlcmlmaWVyCmFuZCByZXR1cm5zIGl0cyBib29sZWFuIHVubW9kaWZpZWQ7IHRoZSByZWdpc3RyeSBuZXZlciBmYWJyaWNhdGVzIGEKcmVzdWx0IGl0c2VsZi4AAAAAAAAMdmVyaWZ5X3Byb29mAAAAAwAAAAAAAAAMcHJvb2Zfc3lzdGVtAAAAEQAAAAAAAAANc3VibWlzc2lvbl9pZAAAAAAAAAYAAAAAAAAABXByb29mAAAAAAAADgAAAAEAAAPpAAAAAQAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAGBSdW5zIG9uY2UsIGF0b21pY2FsbHkgd2l0aCBkZXBsb3ltZW50LCBzbyBub2JvZHkgYnV0IHRoZSBkZXBsb3llciBjYW4KZXZlciBjbGFpbSB0aGUgYWRtaW4gcm9sZS4AAAANX19jb25zdHJ1Y3RvcgAAAAAAAAEAAAAAAAAABWFkbWluAAAAAAAAEwAAAAA=",
        "AAAAAAAAAAAAAAANaXNfcmVnaXN0ZXJlZAAAAAAAAAEAAAAAAAAADHByb29mX3N5c3RlbQAAABEAAAABAAAAAQ==",
        "AAAAAAAAALFGaXJzdCBoYWxmIG9mIGhhbmRpbmcgdGhlIGFkbWluIHJvbGUgdG8gYW5vdGhlciBhZGRyZXNzLCBhcyBpbgpFc2Nyb3dHYXRlLiBOb3RoaW5nIGNoYW5nZXMgaGFuZHMgdW50aWwgdGhhdCBhZGRyZXNzIGNhbGxzCmBhY2NlcHRfYWRtaW5gLCBhbmQgYSBsYXRlciBwcm9wb3NhbCByZXBsYWNlcyB0aGlzIG9uZS4AAAAAAAANcHJvcG9zZV9hZG1pbgAAAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAAAAAAJbmV3X2FkbWluAAAAAAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAAAAAAAObGlzdF92ZXJpZmllcnMAAAAAAAAAAAABAAAD6gAAABE=",
        "AAAAAAAAAD1UaGUgYWRkcmVzcyBhIGBwcm9wb3NlX2FkbWluYCBpcyB3YWl0aW5nIG9uLCBpZiB0aGVyZSBpcyBvbmUuAAAAAAAAEWdldF9wZW5kaW5nX2FkbWluAAAAAAAAAAAAAAEAAAPoAAAAEw==",
        "AAAAAAAAAO1BZGRpdGl2ZS1vbmx5LCBhZG1pbi1nYXRlZCBjYXBhYmlsaXR5IGdyYW50OiB3aGljaCBwcm9vZiBzeXN0ZW1zCipleGlzdCouIEVzY3Jvd0dhdGUgZG9lcyBub3QgY29uc3VsdCB0aGlzIHJlZ2lzdHJ5IGluIFBoYXNlIDEg4oCUIGl0cwpyZXNvbHZlX2NoYWxsZW5nZSByZWplY3RzIFprUHJvb2Ygb3V0cmlnaHQg4oCUIHNvIHJlZ2lzdGVyaW5nIGEgdmVyaWZpZXIKaGVyZSBjYW5ub3QgZGVjaWRlIGEgZGlzcHV0ZS4AAAAAAAARcmVnaXN0ZXJfdmVyaWZpZXIAAAAAAAADAAAAAAAAAAVhZG1pbgAAAAAAABMAAAAAAAAADHByb29mX3N5c3RlbQAAABEAAAAAAAAAEXZlcmlmaWVyX2NvbnRyYWN0AAAAAAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAHdMZXRzIGEgY29tcHJvbWlzZWQgb3IgcmV0aXJlZCB2ZXJpZmllciBiZSBwdWxsZWQgd2l0aG91dCBldmVyIGFkZGluZyBhbgppbXBsaWNpdCBhY2NlcHQgcGF0aCBlbHNld2hlcmUgaW4gdmVyaWZ5X3Byb29mLgAAAAATZGVyZWdpc3Rlcl92ZXJpZmllcgAAAAACAAAAAAAAAAVhZG1pbgAAAAAAABMAAAAAAAAADHByb29mX3N5c3RlbQAAABEAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAABQAAAAAAAAAAAAAADEFkbWluQ2hhbmdlZAAAAAEAAAANYWRtaW5fY2hhbmdlZAAAAAAAAAIAAAAAAAAACW5ld19hZG1pbgAAAAAAABMAAAABAAAAAAAAAAlvbGRfYWRtaW4AAAAAAAATAAAAAAAAAAI=",
        "AAAABQAAAAAAAAAAAAAADUFkbWluUHJvcG9zZWQAAAAAAAABAAAADmFkbWluX3Byb3Bvc2VkAAAAAAACAAAAAAAAAA5wcm9wb3NlZF9hZG1pbgAAAAAAEwAAAAEAAAAAAAAABWFkbWluAAAAAAAAEwAAAAAAAAAC",
        "AAAABQAAAAAAAAAAAAAADVByb29mVmVyaWZpZWQAAAAAAAABAAAADnByb29mX3ZlcmlmaWVkAAAAAAACAAAAAAAAAAxwcm9vZl9zeXN0ZW0AAAARAAAAAQAAAAAAAAANc3VibWlzc2lvbl9pZAAAAAAAAAYAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAElZlcmlmaWVyUmVnaXN0ZXJlZAAAAAAAAQAAABN2ZXJpZmllcl9yZWdpc3RlcmVkAAAAAAIAAAAAAAAADHByb29mX3N5c3RlbQAAABEAAAABAAAAAAAAABF2ZXJpZmllcl9jb250cmFjdAAAAAAAABMAAAAAAAAAAg==",
        "AAAABQAAAAAAAAAAAAAAFFZlcmlmaWVyRGVyZWdpc3RlcmVkAAAAAQAAABV2ZXJpZmllcl9kZXJlZ2lzdGVyZWQAAAAAAAABAAAAAAAAAAxwcm9vZl9zeXN0ZW0AAAARAAAAAQAAAAI=",
        "AAAABAAAAAAAAAAAAAAABUVycm9yAAAAAAAAKwAAAAAAAAASQWxyZWFkeUluaXRpYWxpemVkAAAAAAABAAAAAAAAAA5Ob3RJbml0aWFsaXplZAAAAAAAAgAAAAAAAAAITm90QWRtaW4AAAADAAAAAAAAAA1JbnZhbGlkQ29uZmlnAAAAAAAABAAAAAAAAAAIT3ZlcmZsb3cAAAAFAAAAAAAAAA1JbnZhbGlkQW1vdW50AAAAAAAABgAAAAAAAAAOTm9QZW5kaW5nQWRtaW4AAAAAAAcAAAAAAAAAD05vdFBlbmRpbmdBZG1pbgAAAAAIAAAAAAAAABJTdWJtaXNzaW9uTm90Rm91bmQAAAAAAAoAAAAAAAAACkJvbmRUb29Mb3cAAAAAAAsAAAAAAAAAD0ludmFsaWRUYXNrVHlwZQAAAAAMAAAAAAAAABJJbnZhbGlkRXNjcm93VmFsdWUAAAAAAA0AAAAAAAAAEUludmFsaWRPdXRwdXRIYXNoAAAAAAAADgAAAAAAAAATUmVleGVjdXRvck5vdEFjdGl2ZQAAAAAUAAAAAAAAAA9TdGFrZUJlbG93Rmxvb3IAAAAAFQAAAAAAAAAcU3Rha2VMb2NrZWRCeU9wZW5BdHRlc3RhdGlvbgAAABYAAAAAAAAAD0FscmVhZHlBdHRlc3RlZAAAAAAXAAAAAAAAABtSZWV4ZWN1dG9yQWxyZWFkeVJlZ2lzdGVyZWQAAAAAGAAAAAAAAAAaQXR0ZXN0YXRpb25BbHJlYWR5UmVsZWFzZWQAAAAAABkAAAAAAAAAFlN1Ym1pc3Npb25Ob3RGaW5hbGl6ZWQAAAAAABoAAAAAAAAAFVJlZXhlY3V0b3JOb3RBcHByb3ZlZAAAAAAAABsAAAAAAAAAE1ZvdGVDb250cmFkaWN0c0hhc2gAAAAAHAAAAAAAAAARQWdlbnRDYW5ub3RBdHRlc3QAAAAAAAAdAAAAAAAAABRDaGFsbGVuZ2VBbHJlYWR5T3BlbgAAAB4AAAAAAAAAEUNoYWxsZW5nZU5vdEZvdW5kAAAAAAAAHwAAAAAAAAAVQ2hhbGxlbmdlV2luZG93Q2xvc2VkAAAAAAAAIAAAAAAAAAAZQ2hhbGxlbmdlV2luZG93Tm90RWxhcHNlZAAAAAAAACEAAAAAAAAAFU5vVW5yZXNvbHZlZENoYWxsZW5nZQAAAAAAACIAAAAAAAAAGENoYWxsZW5nZUFscmVhZHlSZXNvbHZlZAAAACMAAAAAAAAAFEFnZW50Q2Fubm90Q2hhbGxlbmdlAAAAJAAAAAAAAAARRGVhZGxpbmVJblRoZVBhc3QAAAAAAAAlAAAAAAAAABJEZWFkbGluZU5vdEVsYXBzZWQAAAAAACYAAAAAAAAAD0FscmVhZHlSZWxlYXNlZAAAAAAnAAAAAAAAABNOb3RVcGhlbGRSZXNvbHV0aW9uAAAAACgAAAAAAAAADkFscmVhZHlTbGFzaGVkAAAAAAApAAAAAAAAABNQYXJ0eU5vdE9uV3JvbmdTaWRlAAAAACoAAAAAAAAAFUluc3VmZmljaWVudENvbnNlbnN1cwAAAAAAACwAAAAAAAAAF0ludmFsaWRSZXNvbHV0aW9uTWV0aG9kAAAAAC0AAAAAAAAADE5vdFNsYXNoYWJsZQAAAC4AAAAAAAAAF0NvbnNlbnN1c0FscmVhZHlSZWFjaGVkAAAAAC8AAAAAAAAAFVZlcmlmaWVyTm90UmVnaXN0ZXJlZAAAAAAAADIAAAAAAAAAGVZlcmlmaWVyQWxyZWFkeVJlZ2lzdGVyZWQAAAAAAAAzAAAAAAAAAA1Qcm9vZlJlamVjdGVkAAAAAAAANA==" ]),
      options
    )
  }
  public readonly fromJSON = {
    get_admin: this.txFromJSON<Option<string>>,
        accept_admin: this.txFromJSON<Result<void>>,
        verify_proof: this.txFromJSON<Result<boolean>>,
        is_registered: this.txFromJSON<boolean>,
        propose_admin: this.txFromJSON<Result<void>>,
        list_verifiers: this.txFromJSON<Array<string>>,
        get_pending_admin: this.txFromJSON<Option<string>>,
        register_verifier: this.txFromJSON<Result<void>>,
        deregister_verifier: this.txFromJSON<Result<void>>
  }
}
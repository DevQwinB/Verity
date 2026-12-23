use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    NotAdmin = 3,
    InvalidConfig = 4,
    Overflow = 5,
    InvalidAmount = 6,
    NoPendingAdmin = 7,
    NotPendingAdmin = 8,

    SubmissionNotFound = 10,
    BondTooLow = 11,
    InvalidTaskType = 12,
    InvalidEscrowValue = 13,
    InvalidOutputHash = 14,

    ReexecutorNotActive = 20,
    StakeBelowFloor = 21,
    StakeLockedByOpenAttestation = 22,
    AlreadyAttested = 23,
    ReexecutorAlreadyRegistered = 24,
    AttestationAlreadyReleased = 25,
    SubmissionNotFinalized = 26,
    ReexecutorNotApproved = 27,
    VoteContradictsHash = 28,
    AgentCannotAttest = 29,

    ChallengeAlreadyOpen = 30,
    ChallengeNotFound = 31,
    ChallengeWindowClosed = 32,
    ChallengeWindowNotElapsed = 33,
    NoUnresolvedChallenge = 34,
    ChallengeAlreadyResolved = 35,
    AgentCannotChallenge = 36,
    DeadlineInThePast = 37,
    DeadlineNotElapsed = 38,
    AlreadyReleased = 39,

    NotUpheldResolution = 40,
    AlreadySlashed = 41,
    PartyNotOnWrongSide = 42,
    InsufficientConsensus = 44,
    InvalidResolutionMethod = 45,
    NotSlashable = 46,
    ConsensusAlreadyReached = 47,

    VerifierNotRegistered = 50,
    VerifierAlreadyRegistered = 51,
    ProofRejected = 52,

    /// The escrow pins an input (`input_hash` on `EscrowRecord`), and the
    /// submission was made on a different one.
    EscrowInputMismatch = 61,

    // Proof-settled disputes (EscrowGate v2). VerifierNotRegistered (50) and
    // ProofRejected (52) above are reused as they are.
    /// `submit` names an `image_id` the admin has not registered.
    ImageNotRegistered = 70,
    /// An `image_id` is given for a `Retrieval` task.
    ImageNotAllowedForTask = 71,
    /// A proof is offered for a submission that committed no `image_id`.
    NotProofEligible = 72,
    /// The journal bytes have the wrong length or shape.
    JournalMalformed = 73,
    /// The journal's format version is not one the contract knows.
    JournalVersionUnsupported = 74,
    /// The journal's input hash differs from the submission's `input_hash`.
    JournalInputMismatch = 75,
    /// The admin registers an `image_id` twice.
    ImageAlreadyRegistered = 76,
}

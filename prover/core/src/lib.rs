//! Plain Rust shared by the guest and the host: no zkVM dependency.

/// Length in bytes of the guest's journal: one sha256 digest.
pub const JOURNAL_LEN: usize = 32;

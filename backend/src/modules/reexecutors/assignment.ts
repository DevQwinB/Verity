import { createHash } from "node:crypto";
import { sql } from "kysely";
import type { SubmissionStatus, TaskType } from "@verity/db";
import type { ConfigRecord } from "escrow-gate";
import { db } from "../../db.js";
import { env } from "../../config/env.js";
import { getGateConfig } from "../../chain/config.js";
import { ledgerHashOf, ledgerOfTransaction } from "../../chain/ledger.js";

/** A retrieval submission gets a full quorum only when it was actually escalated:
 * its spot-check mismatched, a challenge was opened, or the agent was flagged. */
export function needsFullQuorum(sub: {
  task_type: TaskType;
  status: SubmissionStatus;
  full_replay_requested_at?: Date | string | null;
}): boolean {
  return (
    sub.task_type === "deterministic" ||
    sub.status === "disputed" ||
    sub.full_replay_requested_at != null
  );
}

/** The contract's live rules for who may cast a counting vote. */
export interface VoteEligibility {
  allowlist: boolean;
  /** EscrowGate's current min_stake_floor (i128, in stroops). */
  minStakeFloor: bigint;
}

/** The vote-eligibility part of EscrowGate's live config. */
export function eligibilityFrom(
  cfg: Pick<ConfigRecord, "reexecutor_allowlist" | "min_stake_floor">
): VoteEligibility {
  return { allowlist: cfg.reexecutor_allowlist, minStakeFloor: BigInt(cfg.min_stake_floor) };
}

/** The contract's live voting rules, as far as assignment needs them. */
async function votingRules(): Promise<{ quorum: number; eligibility: VoteEligibility }> {
  const cfg = await getGateConfig();
  return { quorum: Number(cfg.quorum_min_reexecutors), eligibility: eligibilityFrom(cfg) };
}

/** Parses a mirrored `numeric` stake into a bigint. Anything that is not a
 * whole number of stroops is treated as unknown (null), never as zero. */
function parseStake(stake: string | bigint): bigint | null {
  if (typeof stake === "bigint") return stake;
  const m = /^\s*(-?\d+)(?:\.0*)?\s*$/.exec(stake);
  return m ? BigInt(m[1]) : null;
}

/**
 * Whether a re-executor row can cast a vote the contract will count, judged by
 * the contract's *current* rules. The mirrored `active` flag alone is not
 * enough: the contract recomputes it only when stake changes, so after an admin
 * raises min_stake_floor an account below the new floor still reads
 * `active = true`, yet attest_replay rejects it (`stake_amount <
 * min_stake_floor`). The comparison is done in bigint, so i128 values above
 * 2^53 compare exactly.
 */
export function canCastVote(
  row: { active: boolean; approved: boolean; stake_amount: string | bigint },
  rules: VoteEligibility
): boolean {
  if (!row.active) return false;
  if (rules.allowlist && !row.approved) return false;
  const stake = parseStake(row.stake_amount);
  return stake !== null && stake >= rules.minStakeFloor;
}

/** The seed that orders re-executors for a submission.
 *
 * With `ledgerHash` (the hash of the ledger the submit transaction landed in)
 * it is sha256(chainSubmissionId | ledgerHash): nobody knows that hash when
 * the transaction is signed, so an agent cannot pick its spot-checker by trying
 * drafts. Submissions adopted before the hash was recorded keep the old
 * sha256(submissionId | chainSubmissionId). */
export function assignmentSeed(submissionId: string, chainSubmissionId: string, ledgerHash?: string | null): string {
  const input = ledgerHash ? `${chainSubmissionId}|${ledgerHash}` : `${submissionId}|${chainSubmissionId}`;
  return createHash("sha256").update(input).digest("hex");
}

export function rankBySeed<T extends { stellar_account: string }>(seed: string, rows: T[]): T[] {
  return rows
    .map((r) => ({ r, rank: createHash("sha256").update(`${seed}|${r.stellar_account}`).digest("hex") }))
    .sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0))
    .map(({ r }) => r);
}

/** The ledger hash that seeds this submission's assignments, recording it first
 * if it is not recorded yet. Null only for a submission that was already
 * assigned before hashes were recorded, which keeps its old seed.
 *
 * `submitLedger` is the ledger of the submit transaction, when the caller has
 * it; otherwise it is asked of the RPC. Throws a TransientError if the chain
 * cannot answer. */
export async function assignmentEntropyOf(
  sub: { id: string; chain_submission_id: string | null; chain_tx_hash: string | null; assignment_entropy: string | null },
  submitLedger?: number
): Promise<string | null> {
  if (sub.assignment_entropy) return sub.assignment_entropy;

  // Assigned under the old scheme: a replay row carrying the old seed, or a
  // spot-check row with no seed at all.
  const oldSeed = assignmentSeed(sub.id, sub.chain_submission_id!);
  const oldReplay = await db
    .selectFrom("replay")
    .select("id")
    .where("submission_id", "=", sub.id)
    .where("assignment_seed", "=", oldSeed)
    .executeTakeFirst();
  const oldSpotCheck = await db
    .selectFrom("spot_check")
    .select("id")
    .where("submission_id", "=", sub.id)
    .where("assignment_seed", "is", null)
    .executeTakeFirst();
  if (oldReplay || oldSpotCheck) return null;

  let ledger = submitLedger;
  if (ledger === undefined) {
    // Every path that records a chain id records the transaction hash with it.
    if (!sub.chain_tx_hash) return null;
    ledger = await ledgerOfTransaction(sub.chain_tx_hash);
  }
  const hash = await ledgerHashOf(ledger);
  await db
    .updateTable("submission")
    .set({ assignment_entropy: hash })
    .where("id", "=", sub.id)
    .where("assignment_entropy", "is", null)
    .execute();
  return hash;
}

/** Drops the submitting agent's own account, which may also be staked as a
 * re-executor: the contract rejects its vote (AgentCannotAttest), so a seat
 * given to it is wasted. */
export function filterEligibleReexecutors<T extends { stellar_account: string }>(
  rows: T[],
  excludeAgentId?: string | null
): T[] {
  return rows.filter((r) => r.stellar_account !== excludeAgentId);
}

/**
 * Re-executors that can actually cast a counting vote right now, in this
 * submission's deterministic order: staked at or above the contract's live
 * min_stake_floor, approved when the contract runs an allow-list, and with a
 * worker that polled for work recently. Ranking is by sha256(seed + account);
 * the seed and the ranked accounts are stored on each replay and spot_check row
 * so anyone can reproduce the selection.
 *
 * Liveness matters because an assignment is a claim on a quorum seat: handing
 * one to an account that staked but runs no worker costs the submission its
 * consensus. Ranking is uniform, not stake-weighted.
 *
 * The SQL filter compares stake_amount as numeric against the floor bound as
 * numeric (never as text, never through a JS number). canCastVote() re-checks
 * each row with the same rule so the two can never drift apart.
 */
async function rankedLiveReexecutors(seed: string, rules: VoteEligibility, agentId: string) {
  let qb = db
    .selectFrom("reexecutor")
    .select(["id", "stellar_account", "active", "approved", "stake_amount"])
    .where("active", "=", true)
    .where(sql<boolean>`stake_amount >= ${rules.minStakeFloor.toString()}::numeric`)
    .where("last_seen_at", ">", sql<Date>`now() - (${env.REEXECUTOR_LIVENESS_S} || ' seconds')::interval`);
  if (rules.allowlist) qb = qb.where("approved", "=", true);
  const live = (await qb.execute()).filter((r) => canCastVote(r, rules));
  return rankBySeed(seed, filterEligibleReexecutors(live, agentId));
}

/** Adds up to `count` re-executors who hold no row yet in `table` for this
 * submission, in ranked order. Returns how many were added. */
async function assignNext(
  table: "replay" | "spot_check",
  submissionId: string,
  seed: string,
  rules: VoteEligibility,
  count: number,
  agentId: string
): Promise<number> {
  if (count <= 0) return 0;
  const taken = new Set(
    (
      await db.selectFrom(table).select("reexecutor_id").where("submission_id", "=", submissionId).execute()
    ).map((row) => row.reexecutor_id)
  );
  const ranked = await rankedLiveReexecutors(seed, rules, agentId);
  const next = ranked.filter((r) => !taken.has(r.id)).slice(0, count);
  const audit = {
    assignment_seed: seed,
    candidate_accounts: JSON.stringify(ranked.map((r) => r.stellar_account)),
  };
  for (const r of next) {
    if (table === "replay") {
      await db
        .insertInto("replay")
        .values({ submission_id: submissionId, reexecutor_id: r.id, ...audit })
        .onConflict((oc) => oc.columns(["submission_id", "reexecutor_id"]).doNothing())
        .execute();
    } else {
      await db
        .insertInto("spot_check")
        .values({ submission_id: submissionId, reexecutor_id: r.id, ...audit })
        .onConflict((oc) => oc.columns(["submission_id", "reexecutor_id"]).doNothing())
        .execute();
    }
  }
  return next.length;
}

/**
 * First assignment for a new submission. A deterministic task (or any task
 * forced to a full quorum) gets the contract's quorum plus REPLAY_OVERASSIGN
 * spare re-executors: the contract counts any eligible vote, so a spare costs
 * nothing and keeps one slow worker from stalling the verdict. A retrieval
 * task gets a single sampled spot-checker.
 *
 * If nobody is online nothing is assigned here; topUpAssignments() picks the
 * submission up as soon as somebody is.
 */
export function replayWantCount(quorum: number, overassign: number, held: number): number {
  return quorum + overassign - held;
}

export async function assignReplayJobs(params: {
  submissionId: string;
  chainSubmissionId: string;
  taskType: TaskType;
  /** The submitting account, which is never assigned its own work. */
  agentId: string;
  /** Force a full replay quorum even for a retrieval task — used when a
   * spot-check mismatches or a challenge is opened, where a single sampled
   * vote can never reach on-chain consensus on its own. */
  fullQuorum?: boolean;
}) {
  if (params.taskType === "unverifiable") return;
  const { quorum, eligibility } = await votingRules();
  const sub = await db
    .selectFrom("submission")
    .select(["id", "chain_tx_hash", "assignment_entropy"])
    .where("id", "=", params.submissionId)
    .executeTakeFirstOrThrow();
  const seed = assignmentSeed(
    params.submissionId,
    params.chainSubmissionId,
    await assignmentEntropyOf({ ...sub, chain_submission_id: params.chainSubmissionId })
  );

  if (params.taskType === "deterministic" || params.fullQuorum) {
    const held = await db
      .selectFrom("replay")
      .select(sql<string>`count(*)`.as("count"))
      .where("submission_id", "=", params.submissionId)
      .where("status", "!=", "missed")
      .executeTakeFirst();
    const want = replayWantCount(quorum, env.REPLAY_OVERASSIGN, Number(held?.count ?? 0));
    await assignNext("replay", params.submissionId, seed, eligibility, want, params.agentId);
  } else {
    await assignNext("spot_check", params.submissionId, seed, eligibility, 1, params.agentId);
  }
}

/** Escalates a submission to a full replay quorum. Idempotent: re-executors
 * that already hold a replay row (assigned or attested) are left untouched. */
export async function escalateToFullReplay(submissionId: string) {
  const sub = await db
    .selectFrom("submission")
    .selectAll()
    .where("id", "=", submissionId)
    .executeTakeFirst();
  if (!sub?.chain_submission_id) return;
  if (!sub.full_replay_requested_at) {
    await db
      .updateTable("submission")
      .set({ full_replay_requested_at: new Date() })
      .where("id", "=", submissionId)
      .where("full_replay_requested_at", "is", null)
      .execute();
  }
  await assignReplayJobs({
    submissionId: sub.id,
    chainSubmissionId: sub.chain_submission_id,
    taskType: sub.task_type,
    agentId: sub.agent_id,
    fullQuorum: true,
  });
}

/** PRD §5: a spot-check mismatch "flags every other unverified submission
 * from that agent for review" — here, review means a full replay quorum
 * instead of the sampled spot-check they would otherwise have received. */
export async function escalateAgentPendingSubmissions(agentId: string, exceptSubmissionId: string) {
  const others = await db
    .selectFrom("submission")
    .select(["id"])
    .where("agent_id", "=", agentId)
    .where("status", "=", "pending")
    .where("chain_submission_id", "is not", null)
    .where("id", "!=", exceptSubmissionId)
    .execute();
  for (const other of others) {
    await escalateToFullReplay(other.id);
  }
}

/**
 * Keeps every open submission supplied with enough working re-executors to
 * reach quorum. An assignment still unanswered after REPLAY_REASSIGN_AFTER_S
 * stops counting — its re-executor may be offline — and the next-ranked live
 * one is asked as well. The slow one's row stays, and its vote still counts
 * if it arrives. Returns how many assignments were added.
 */
export async function topUpAssignments(): Promise<number> {
  const open = await db
    .selectFrom("submission")
    .select(["id", "chain_submission_id", "task_type", "status", "full_replay_requested_at", "agent_id", "assignment_entropy", "chain_tx_hash"])
    .where("status", "in", ["pending", "disputed"])
    .where("chain_submission_id", "is not", null)
    // Once the window has closed on an unchallenged submission the sweep
    // finalizes it; a vote arriving after that would be rejected anyway.
    .where((eb) =>
      eb.or([
        eb("status", "=", "disputed"),
        sql<boolean>`submitted_at + (challenge_window_s || ' seconds')::interval > now()`,
      ])
    )
    .execute();
  if (open.length === 0) return 0;

  const { quorum, eligibility } = await votingRules();
  const freshSince = sql<Date>`now() - (${env.REPLAY_REASSIGN_AFTER_S} || ' seconds')::interval`;
  let added = 0;

  for (const sub of open) {
    // The relay route records the chain id before the indexer adopts the row,
    // so the hash may still have to be looked up here. Without it, wait for
    // the next tick rather than rank with a seed the agent could predict.
    let seed: string;
    try {
      seed = assignmentSeed(sub.id, sub.chain_submission_id!, await assignmentEntropyOf(sub));
    } catch (err) {
      console.warn(`[assignment] submission ${sub.id} not topped up yet:`, err);
      continue;
    }
    const replays = await db
      .selectFrom("replay")
      .select([
        sql<string>`count(*) filter (where status = 'confirmed_onchain')`.as("confirmed"),
        sql<string>`count(*) filter (where status = 'assigned' and assigned_at > ${freshSince})`.as("fresh"),
        sql<string>`count(*)`.as("total"),
      ])
      .where("submission_id", "=", sub.id)
      .executeTakeFirst();

    if (needsFullQuorum(sub)) {
      const working = Number(replays?.confirmed ?? 0) + Number(replays?.fresh ?? 0);
      added += await assignNext("replay", sub.id, seed, eligibility, quorum - working, sub.agent_id);
      continue;
    }

    // Retrieval, not escalated: one spot-check answer is all it needs.
    const spot = await db
      .selectFrom("spot_check")
      .select([
        sql<string>`count(*) filter (where result is not null)`.as("answered"),
        sql<string>`count(*) filter (where result is null and sampled_at > ${freshSince})`.as("fresh"),
      ])
      .where("submission_id", "=", sub.id)
      .executeTakeFirst();
    if (Number(spot?.answered ?? 0) === 0 && Number(spot?.fresh ?? 0) === 0) {
      added += await assignNext("spot_check", sub.id, seed, eligibility, 1, sub.agent_id);
    }
  }
  return added;
}

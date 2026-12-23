import "../test/env-setup.js";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { dbTests, reset, setupTestDb, teardownTestDb } from "../test/db-harness.js";
import { insertMarketplace, insertReexecutor, insertSubmission, subscribe } from "../test/db-fixtures.js";
import { db } from "../db.js";
import { env } from "../config/env.js";
import { recordTerminalVerdict } from "../modules/submissions/verdict.js";
import type { EnqueuedWebhook } from "../modules/webhooks/dispatcher.js";
import {
  expireChallengesOnce,
  purgeDraftsOnce,
  resolveChallengesOnce,
  schedulerChain,
  settleOnce,
  sweepOnce,
} from "./scheduler.js";

before(async () => {
  if (!dbTests.skip) await setupTestDb();
});
after(async () => {
  if (!dbTests.skip) await teardownTestDb();
});

let marketplaceId: string;
beforeEach(async () => {
  if (dbTests.skip) return;
  await reset();
  marketplaceId = await insertMarketplace();
});

test("recordTerminalVerdict from two concurrent callers dispatches one webhook", dbTests, async () => {
  const sub = await insertSubmission(marketplaceId);
  await subscribe(marketplaceId, ["submission.verified"]);
  const sent: string[] = [];
  const attemptDelivery = async ({ delivery }: EnqueuedWebhook) => {
    sent.push(delivery.event_type);
  };

  await Promise.all([
    recordTerminalVerdict(sub.id, "verified", "tx_1", undefined, { attemptDelivery }),
    recordTerminalVerdict(sub.id, "verified", "tx_2", undefined, { attemptDelivery }),
  ]);

  assert.deepEqual(sent, ["submission.verified"]);
  assert.equal((await db.selectFrom("webhook_delivery").select("id").execute()).length, 1);
});

test("settleOnce does not stamp settled_at before votes are indexed within the grace period", dbTests, async () => {
  const sub = await insertSubmission(marketplaceId, {
    chain_submission_id: "200",
    status: "verified",
    resolution_method: "reexecution_consensus",
    updated_at: new Date(),
  });
  const rex = await insertReexecutor();
  await db
    .insertInto("replay")
    .values({ submission_id: sub.id, reexecutor_id: rex.id, status: "confirmed_onchain", match: true })
    .execute();

  // The contract holds two votes; only one has been indexed.
  schedulerChain.readSubmission = async () => ({ match_votes: 2, mismatch_votes: 0 }) as any;
  const released: string[] = [];
  schedulerChain.releaseAttestationLockOnChain = async (_id, account) => {
    released.push(account);
    return { txHash: "release_tx", feeStroops: 1n };
  };

  assert.equal(await settleOnce(), 0);
  assert.equal(await settleOnce(), 0, "a second pass is no different");

  const row = await db.selectFrom("submission").select("settled_at").where("id", "=", sub.id).executeTakeFirstOrThrow();
  assert.equal(row.settled_at, null);
  assert.deepEqual(released, [], "no lock is released before every vote is in");
});

const HOUR_MS = 3_600_000;
/** On-chain consensus that `verified` was right, as far as the keeper reads it. */
const consensusRecord = async () =>
  ({
    finalized: false,
    match_votes: 2,
    mismatch_votes: 0,
    cfg_quorum_min_reexecutors: 2,
    cfg_quorum_supermajority_bps: 6700,
    bonded_weight_matched: 10n,
    bonded_weight_mismatched: 0n,
    resolution_method: { tag: "ReexecutionConsensus" },
  }) as any;
const finalizeRow = (id: string) =>
  db
    .selectFrom("submission")
    .select(["status", "finalize_tx_hash", "finalize_fee_stroops"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

test("sweepOnce stores the finalize fee, and none when it could not be read", dbTests, async () => {
  const due = { status: "pending", challenge_window_s: 60, submitted_at: new Date(Date.now() - HOUR_MS) } as const;
  const paid = await insertSubmission(marketplaceId, { ...due, chain_submission_id: "1" });
  const unread = await insertSubmission(marketplaceId, { ...due, chain_submission_id: "2" });
  schedulerChain.readSubmission = consensusRecord;
  schedulerChain.finalizeOnChain = async (id) => ({
    status: "verified",
    txHash: `tx_${id}`,
    feeStroops: id === "1" ? 627181n : null,
  });

  assert.equal(await sweepOnce(), 2);

  assert.deepEqual(await finalizeRow(paid.id), {
    status: "verified",
    finalize_tx_hash: "tx_1",
    finalize_fee_stroops: "627181",
  });
  assert.deepEqual(await finalizeRow(unread.id), {
    status: "verified",
    finalize_tx_hash: "tx_2",
    finalize_fee_stroops: null,
  });
});

test("a finalize fee is not stored against somebody else's transaction", dbTests, async () => {
  const sub = await insertSubmission(marketplaceId, {
    status: "pending",
    challenge_window_s: 60,
    submitted_at: new Date(Date.now() - HOUR_MS),
    chain_submission_id: "1",
    finalize_tx_hash: "their_tx",
  });
  schedulerChain.readSubmission = consensusRecord;
  schedulerChain.finalizeOnChain = async () => ({ status: "verified", txHash: "our_tx", feeStroops: 5n });

  await sweepOnce();

  assert.deepEqual(await finalizeRow(sub.id), {
    status: "verified",
    finalize_tx_hash: "their_tx",
    finalize_fee_stroops: null,
  });
});

test("resolving and expiring a challenge store the fee paid", dbTests, async () => {
  const disputed = async (chain_submission_id: string) => {
    const sub = await insertSubmission(marketplaceId, {
      status: "disputed",
      challenge_window_s: 60,
      chain_submission_id,
    });
    await db
      .insertInto("challenge")
      .values({
        submission_id: sub.id,
        challenger_account: "GCHALLENGER",
        challenger_bond: "1",
        opened_at: new Date(Date.now() - HOUR_MS),
      })
      .execute();
    return sub.id;
  };
  schedulerChain.readSubmission = consensusRecord;
  schedulerChain.resolveChallengeOnChain = async () => ({ status: "slashed", txHash: "resolve_tx", feeStroops: 7n });
  schedulerChain.finalizeOnChain = async () => ({ status: "expired_unverified", txHash: "expire_tx", feeStroops: 8n });

  const resolved = await disputed("1");
  assert.equal(await resolveChallengesOnce(), 1);
  assert.equal((await finalizeRow(resolved)).finalize_fee_stroops, "7");

  await db.updateTable("challenge").set({ resolved_at: new Date() }).execute();
  const expired = await disputed("2");
  assert.equal(await expireChallengesOnce(), 1);
  assert.equal((await finalizeRow(expired)).finalize_fee_stroops, "8");
});

test("settleOnce stores the fee of each lock release", dbTests, async () => {
  const sub = await insertSubmission(marketplaceId, {
    chain_submission_id: "1",
    status: "verified",
    resolution_method: "reexecution_consensus",
  });
  const fees = new Map<string, bigint | null>();
  for (const fee of [51057n, null]) {
    const rex = await insertReexecutor();
    fees.set(rex.stellar_account, fee);
    await db
      .insertInto("replay")
      .values({ submission_id: sub.id, reexecutor_id: rex.id, status: "confirmed_onchain", match: true })
      .execute();
  }
  schedulerChain.readSubmission = async () => ({ match_votes: 2, mismatch_votes: 0 }) as any;
  schedulerChain.releaseAttestationLockOnChain = async (_id, account) => ({
    txHash: "release_tx",
    feeStroops: fees.get(account)!,
  });

  await settleOnce();

  const replays = await db.selectFrom("replay").select(["lock_released_at", "lock_release_fee_stroops"]).execute();
  assert.ok(replays.every((r) => r.lock_released_at), "a fee that could not be read does not hold up the release");
  assert.deepEqual(replays.map((r) => r.lock_release_fee_stroops).sort(), ["51057", null]);
});

test("purgeDraftsOnce keeps a recently updated draft and deletes an expired one", dbTests, async () => {
  const expiredAt = new Date(Date.now() - (env.DRAFT_TTL_S + 3600) * 1000);
  // Old when created, but retried a moment ago: the clock runs from updated_at.
  const recent = await insertSubmission(marketplaceId, { created_at: expiredAt, updated_at: new Date() });
  const expired = await insertSubmission(marketplaceId, { created_at: expiredAt, updated_at: expiredAt });

  assert.equal(await purgeDraftsOnce(), 1);
  assert.equal(await purgeDraftsOnce(), 0);

  const ids = (await db.selectFrom("submission").select("id").execute()).map((r) => r.id);
  assert.deepEqual(ids, [recent.id]);
  assert.ok(!ids.includes(expired.id));
});

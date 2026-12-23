import "../test/env-setup.js";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { dbTests, reset, setupTestDb, teardownTestDb } from "../test/db-harness.js";
import { insertMarketplace, insertReexecutor, insertSubmission, subscribe } from "../test/db-fixtures.js";
import { db } from "../db.js";
import { env } from "../config/env.js";
import { recordTerminalVerdict } from "../modules/submissions/verdict.js";
import type { EnqueuedWebhook } from "../modules/webhooks/dispatcher.js";
import { purgeDraftsOnce, schedulerChain, settleOnce } from "./scheduler.js";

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
    return "release_tx";
  };

  assert.equal(await settleOnce(), 0);
  assert.equal(await settleOnce(), 0, "a second pass is no different");

  const row = await db.selectFrom("submission").select("settled_at").where("id", "=", sub.id).executeTakeFirstOrThrow();
  assert.equal(row.settled_at, null);
  assert.deepEqual(released, [], "no lock is released before every vote is in");
});

const CONSENSUS = { tag: "ReexecutionConsensus", values: undefined };

/** A finalized submission with one wrong-side and two winning votes indexed,
 * inserted so the wrong vote is NOT first in the table. */
async function finalizedWithVotes(chainId: string, winning: boolean, method = "reexecution_consensus") {
  const sub = await insertSubmission(marketplaceId, {
    chain_submission_id: chainId,
    status: winning ? "verified" : "slashed",
    resolution_method: method as any,
    updated_at: new Date(),
  });
  const winnerA = await insertReexecutor();
  const loser = await insertReexecutor();
  const winnerB = await insertReexecutor();
  for (const [rex, match] of [
    [winnerA, winning],
    [loser, !winning],
    [winnerB, winning],
  ] as const) {
    await db
      .insertInto("replay")
      .values({ submission_id: sub.id, reexecutor_id: rex.id, status: "confirmed_onchain", match })
      .execute();
  }
  return {
    sub,
    winners: [winnerA.stellar_account, winnerB.stellar_account],
    loser: loser.stellar_account,
  };
}

function chainRecord(verdict: "Verified" | "Slashed", methodTag = "ReexecutionConsensus") {
  return {
    finalized: true,
    verdict: { tag: verdict, values: undefined },
    resolution_method: methodTag === "ReexecutionConsensus" ? CONSENSUS : { tag: methodTag, values: undefined },
    match_votes: verdict === "Verified" ? 2 : 1,
    mismatch_votes: verdict === "Verified" ? 1 : 2,
  } as any;
}

test("settleOnce releases the wrong-side vote before the winners, then checks each winner's reward", dbTests, async () => {
  const { sub, winners, loser } = await finalizedWithVotes("300", true);
  schedulerChain.readSubmission = async () => chainRecord("Verified");
  const calls: string[] = [];
  schedulerChain.releaseAttestationLockOnChain = async (_id, account) => {
    calls.push(`release:${account}`);
    return "release_tx";
  };
  schedulerChain.claimVoterRewardOnChain = async (_id, account) => {
    calls.push(`claim:${account}`);
    return account === winners[0] ? 40n : 0n;
  };

  assert.equal(await settleOnce(), 1);
  assert.equal(calls[0], `release:${loser}`, "the wrong vote is released (and slashed) first");
  assert.deepEqual(calls.slice(1, 3).sort(), winners.map((w) => `release:${w}`).sort());
  assert.deepEqual(calls.slice(3).sort(), winners.map((w) => `claim:${w}`).sort(), "only winners are checked, after every release");
  assert.ok(!calls.includes(`claim:${loser}`));
  const row = await db.selectFrom("submission").select("settled_at").where("id", "=", sub.id).executeTakeFirstOrThrow();
  assert.notEqual(row.settled_at, null);
});

test("settleOnce on a slashed consensus treats the mismatch voters as the winners", dbTests, async () => {
  const { winners, loser } = await finalizedWithVotes("301", false);
  schedulerChain.readSubmission = async () => chainRecord("Slashed");
  const calls: string[] = [];
  schedulerChain.releaseAttestationLockOnChain = async (_id, account) => {
    calls.push(`release:${account}`);
    return "release_tx";
  };
  schedulerChain.claimVoterRewardOnChain = async (_id, account) => {
    calls.push(`claim:${account}`);
    return 0n;
  };

  assert.equal(await settleOnce(), 1);
  assert.equal(calls[0], `release:${loser}`);
  assert.deepEqual(calls.filter((c) => c.startsWith("claim:")).sort(), winners.map((w) => `claim:${w}`).sort());
});

test("settleOnce claims nothing for a window_elapsed verdict", dbTests, async () => {
  await finalizedWithVotes("302", true, "window_elapsed");
  schedulerChain.readSubmission = async () => chainRecord("Verified", "WindowElapsed");
  schedulerChain.releaseAttestationLockOnChain = async () => "release_tx";
  let claims = 0;
  schedulerChain.claimVoterRewardOnChain = async () => {
    claims++;
    return 0n;
  };

  assert.equal(await settleOnce(), 1);
  assert.equal(claims, 0);
});

test("settleOnce retries a failed claim on the next tick and settles once it succeeds", dbTests, async () => {
  const { sub, winners } = await finalizedWithVotes("303", true);
  schedulerChain.readSubmission = async () => chainRecord("Verified");
  let releases = 0;
  schedulerChain.releaseAttestationLockOnChain = async () => {
    releases++;
    return "release_tx";
  };
  let failNext = true;
  const claimed: string[] = [];
  schedulerChain.claimVoterRewardOnChain = async (_id, account) => {
    if (failNext && account === winners[1]) throw new Error("rpc down");
    claimed.push(account);
    return 0n;
  };

  const origError = console.error;
  console.error = () => {};
  try {
    assert.equal(await settleOnce(), 0, "a failed claim holds settlement for a retry");
  } finally {
    console.error = origError;
  }
  const held = await db.selectFrom("submission").select("settled_at").where("id", "=", sub.id).executeTakeFirstOrThrow();
  assert.equal(held.settled_at, null);
  assert.equal(releases, 3);

  failNext = false;
  assert.equal(await settleOnce(), 1);
  assert.equal(releases, 3, "released locks are not released again");
  assert.ok(claimed.includes(winners[1]), "the failed claim is retried");
});

test("settleOnce settles past the grace period even if a claim keeps failing", dbTests, async () => {
  const { sub } = await finalizedWithVotes("304", true);
  await db
    .updateTable("submission")
    .set({ updated_at: new Date(Date.now() - 3600 * 1000) })
    .where("id", "=", sub.id)
    .execute();
  schedulerChain.readSubmission = async () => chainRecord("Verified");
  schedulerChain.releaseAttestationLockOnChain = async () => "release_tx";
  schedulerChain.claimVoterRewardOnChain = async () => {
    throw new Error("still failing");
  };

  const origError = console.error;
  const origWarn = console.warn;
  const warned: string[] = [];
  console.error = () => {};
  console.warn = (...args: any[]) => warned.push(args.join(" "));
  try {
    assert.equal(await settleOnce(), 1);
  } finally {
    console.error = origError;
    console.warn = origWarn;
  }
  assert.ok(warned.some((w) => w.includes("claim_voter_reward()")));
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

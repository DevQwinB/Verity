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

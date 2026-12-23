import "../test/env-setup.js";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { sql } from "kysely";
import { dbTests, reset, setupTestDb, teardownTestDb } from "../test/db-harness.js";
import { insertMarketplace, insertReexecutor, insertSubmission, subscribe } from "../test/db-fixtures.js";
import { db } from "../db.js";
import { gateConfigSource } from "../chain/config.js";
import { recordTerminalVerdict } from "../modules/submissions/verdict.js";
import { handleEvent } from "./indexer.js";
import { reconcileOnce, schedulerChain } from "./scheduler.js";

gateConfigSource.fetch = async () =>
  ({ quorum_min_reexecutors: 2, reexecutor_allowlist: false, min_stake_floor: 1000n }) as any;

const closedAt = new Date("2026-11-22T10:00:00Z");
/** The rows are what matters here; nothing is sent. */
const deps = { attemptDelivery: async () => {}, readSubmission: async () => null };

before(async () => {
  if (dbTests.skip) return;
  await setupTestDb();
  await sql`
    create function refuse_insert() returns trigger language plpgsql as
    $$ begin raise exception 'insert refused by the test'; end $$
  `.execute(db);
});
after(async () => {
  if (!dbTests.skip) await teardownTestDb();
});

let marketplaceId: string;
beforeEach(async () => {
  if (dbTests.skip) return;
  await reset();
  marketplaceId = await insertMarketplace();
  await subscribe(marketplaceId, ["submission.verified", "submission.disputed"]);
  await subscribe(marketplaceId, ["submission.verified", "submission.disputed"]);
});

/** Makes every insert into `table` fail, as a database fault would. */
async function whileInsertsFail(table: "webhook_delivery" | "replay", run: () => Promise<void>) {
  await sql`create trigger refuse before insert on ${sql.table(table)} execute function refuse_insert()`.execute(db);
  try {
    await run();
  } finally {
    await sql`drop trigger refuse on ${sql.table(table)}`.execute(db);
  }
}

const statusOf = async (id: string) =>
  (await db.selectFrom("submission").select("status").where("id", "=", id).executeTakeFirstOrThrow()).status;
const deliveries = async () => (await db.selectFrom("webhook_delivery").select("event_type").execute()).length;
const challenges = async () => (await db.selectFrom("challenge").select("id").execute()).length;
const assignments = async () => (await db.selectFrom("replay").select("id").execute()).length;

const openChallenge = () =>
  handleEvent(["challenge_opened", 1n], { challenger: "GCHALLENGER", bond: 500n }, 100, "chal_tx", closedAt);

test("a verdict whose delivery rows cannot be written is not committed, and the retry does both", dbTests, async () => {
  const sub = await insertSubmission(marketplaceId);

  await whileInsertsFail("webhook_delivery", async () => {
    await assert.rejects(recordTerminalVerdict(sub.id, "verified", "tx", undefined, deps), /refused by the test/);
  });
  assert.equal(await statusOf(sub.id), "pending");
  assert.equal(await deliveries(), 0);

  await recordTerminalVerdict(sub.id, "verified", "tx", undefined, deps);
  assert.equal(await statusOf(sub.id), "verified");
  assert.equal(await deliveries(), 2);
});

test("concurrent verdict writers create exactly one set of delivery rows", dbTests, async () => {
  const sub = await insertSubmission(marketplaceId);

  await Promise.all(
    Array.from({ length: 8 }, (_, i) => recordTerminalVerdict(sub.id, "verified", `tx_${i}`, undefined, deps))
  );

  assert.equal(await statusOf(sub.id), "verified");
  assert.equal(await deliveries(), 2);
});

test("a challenge whose delivery rows cannot be written is not committed, and the retry does it all", dbTests, async () => {
  const sub = await insertSubmission(marketplaceId, { chain_submission_id: "1" });

  await whileInsertsFail("webhook_delivery", async () => {
    await assert.rejects(openChallenge(), /refused by the test/);
  });
  assert.equal(await challenges(), 0);
  assert.equal(await statusOf(sub.id), "pending");

  await openChallenge();
  assert.equal(await challenges(), 1);
  assert.equal(await statusOf(sub.id), "disputed");
  assert.equal(await deliveries(), 2);
});

test("an escalation that failed is redone when the challenge event is retried", dbTests, async () => {
  await insertSubmission(marketplaceId, { chain_submission_id: "1" });
  await insertReexecutor();
  await insertReexecutor();

  await whileInsertsFail("replay", async () => {
    await assert.rejects(openChallenge(), /refused by the test/);
  });
  assert.equal(await challenges(), 1, "the challenge itself committed");
  assert.equal(await assignments(), 0);

  await openChallenge();
  assert.equal(await assignments(), 2);
  assert.equal(await deliveries(), 2, "the retry does not announce the challenge again");
});

test("the reconcile pass records a missed challenge with its delivery rows or not at all", dbTests, async () => {
  const sub = await insertSubmission(marketplaceId, { chain_submission_id: "1", submitted_at: new Date(0) });
  schedulerChain.readSubmission = async () =>
    ({ finalized: false, submitted_at: 0n, challenge_window_s: 300n, escrow_value: 1000n, cfg_challenger_bond_min_bps: 500 }) as any;
  schedulerChain.readChallenge = async () =>
    ({ challenger: "GCHALLENGER", bond: 500n, opened_at: 100n, resolution: { tag: "Open" }, resolution_method: { tag: "None" } }) as any;

  await whileInsertsFail("webhook_delivery", async () => {
    await reconcileOnce();
  });
  assert.equal(await challenges(), 0);
  assert.equal(await statusOf(sub.id), "pending");

  await reconcileOnce();
  assert.equal(await challenges(), 1);
  assert.equal(await statusOf(sub.id), "disputed");
  assert.equal(await deliveries(), 2);
});

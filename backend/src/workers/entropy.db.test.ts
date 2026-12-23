import "../test/env-setup.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { nativeToScVal } from "@stellar/stellar-sdk";
import { dbTests, reset, setupTestDb, teardownTestDb } from "../test/db-harness.js";
import { insertMarketplace, insertReexecutor, insertSubmission } from "../test/db-fixtures.js";
import { db } from "../db.js";
import { env } from "../config/env.js";
import { gateConfigSource } from "../chain/config.js";
import { server } from "../chain/rpc.js";
import { ledgerSource } from "../chain/ledger.js";
import { assignmentSeed, topUpAssignments } from "../modules/reexecutors/assignment.js";
import { handleEvent, indexerChain } from "./indexer.js";
import { purgeDraftsOnce } from "./scheduler.js";
import { isTransientError } from "./transient.js";

gateConfigSource.fetch = async () =>
  ({ quorum_min_reexecutors: 2, reexecutor_allowlist: false, min_stake_floor: 1000n }) as any;
indexerChain.readSubmission = async () => null;

/** The ledgers asked for, and what the RPC answers. */
let asked: number[] = [];
let ledgers: (sequence: number) => Array<{ sequence: number; hash: string }>;
ledgerSource.getLedgers = async ({ startLedger }: any) => {
  asked.push(startLedger);
  return { ledgers: ledgers(startLedger) } as any;
};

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
  for (let i = 0; i < 4; i++) await insertReexecutor();
  asked = [];
  ledgers = (sequence) => [{ sequence, hash: `hash-of-${sequence}` }];
});

const seedFor = (hash: string) => createHash("sha256").update(`1|${hash}`).digest("hex");
const submitted = (txHash: string) =>
  handleEvent(["submission_created", 1n], { escrow_value: 1000n }, 123, txHash, new Date());
const entropyOf = async (id: string) =>
  (await db.selectFrom("submission").select("assignment_entropy").where("id", "=", id).executeTakeFirstOrThrow())
    .assignment_entropy;
const rows = (table: "replay" | "spot_check") => db.selectFrom(table).selectAll().execute();

test("assignments are seeded from the hash of the event's ledger and record how to recompute them", dbTests, async () => {
  const draft = await insertSubmission(marketplaceId, { task_type: "retrieval", chain_tx_hash: "submit_tx" });

  await submitted("submit_tx");
  await submitted("submit_tx");

  assert.deepEqual(asked, [123], "the hash is read once, from the event's own ledger");
  assert.equal(await entropyOf(draft.id), "hash-of-123");
  const [spot] = await rows("spot_check");
  assert.equal(spot.assignment_seed, seedFor("hash-of-123"));
  assert.equal(spot.candidate_accounts!.length, 4);

  // A later top-up ranks with the same seed.
  await db.updateTable("spot_check").set({ sampled_at: new Date(0) }).execute();
  assert.equal(await topUpAssignments(), 1);
  const all = await rows("spot_check");
  assert.deepEqual(new Set(all.map((r) => r.assignment_seed)), new Set([seedFor("hash-of-123")]));
});

test("replay rows carry the seed and the ranked candidates", dbTests, async () => {
  await insertSubmission(marketplaceId, { chain_tx_hash: "submit_tx" });

  await submitted("submit_tx");

  const replays = await rows("replay");
  assert.ok(replays.length >= 2);
  const ranked = replays[0].candidate_accounts!;
  assert.equal(ranked.length, 4);
  const rank = (a: string) => createHash("sha256").update(`${seedFor("hash-of-123")}|${a}`).digest("hex");
  assert.deepEqual(ranked, [...ranked].sort((a, b) => (rank(a) < rank(b) ? -1 : 1)));
  assert.ok(replays.every((r) => r.assignment_seed === seedFor("hash-of-123")));
});

test("without the ledger hash nothing is adopted and the failure is transient", dbTests, async () => {
  const draft = await insertSubmission(marketplaceId, { chain_tx_hash: "submit_tx" });
  const failures: Array<typeof ledgers> = [
    () => {
      throw { code: -32600, message: "startLedger must be within the ledger range" };
    },
    () => [],
    (sequence) => [{ sequence: sequence + 1, hash: "another-ledger" }],
  ];

  for (const failure of failures) {
    ledgers = failure;
    await assert.rejects(submitted("submit_tx"), (err) => isTransientError(err));
  }

  const row = await db.selectFrom("submission").selectAll().where("id", "=", draft.id).executeTakeFirstOrThrow();
  assert.equal(row.chain_submission_id, null);
  assert.equal((await rows("replay")).length, 0);
});

test("a relayed row not yet indexed is topped up with the ledger hash, never the old seed", dbTests, async () => {
  const sub = await insertSubmission(marketplaceId, {
    task_type: "retrieval",
    chain_submission_id: "1",
    chain_tx_hash: "relayed_tx",
  });
  let status = "NOT_FOUND";
  ledgerSource.getTransaction = async () => ({ status, ledger: 789 }) as any;

  assert.equal(await topUpAssignments(), 0, "waits while the transaction cannot be read");
  assert.equal((await rows("spot_check")).length, 0);

  status = "SUCCESS";
  assert.equal(await topUpAssignments(), 1);
  assert.equal(await entropyOf(sub.id), "hash-of-789");
  assert.equal((await rows("spot_check"))[0].assignment_seed, seedFor("hash-of-789"));
});

test("a submission assigned before hashes were recorded keeps its old seed", dbTests, async () => {
  const sub = await insertSubmission(marketplaceId, { chain_submission_id: "1", chain_tx_hash: "old_tx" });
  const oldSeed = assignmentSeed(sub.id, "1");
  const rex = await insertReexecutor();
  await db
    .insertInto("replay")
    .values({ submission_id: sub.id, reexecutor_id: rex.id, assignment_seed: oldSeed, assigned_at: new Date(0) })
    .execute();

  assert.ok((await topUpAssignments()) > 0);

  assert.deepEqual(asked, []);
  assert.equal(await entropyOf(sub.id), null);
  assert.ok((await rows("replay")).every((r) => r.assignment_seed === oldSeed));
});

test("a relayed draft adopted by the scheduler is seeded from its transaction's ledger", dbTests, async () => {
  const old = new Date(Date.now() - (env.DRAFT_TTL_S + 60) * 1000);
  const draft = await insertSubmission(marketplaceId, {
    chain_tx_hash: "relayed_tx",
    relay_started_at: old,
    updated_at: old,
  });
  server.getTransaction = (async () => ({
    status: "SUCCESS",
    ledger: 456,
    returnValue: nativeToScVal(1n, { type: "u64" }),
  })) as any;

  await purgeDraftsOnce();

  assert.deepEqual(asked, [456]);
  assert.equal(await entropyOf(draft.id), "hash-of-456");
});

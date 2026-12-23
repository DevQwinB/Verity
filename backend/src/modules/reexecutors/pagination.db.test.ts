import "../../test/env-setup.js";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { KyselyPlugin } from "kysely";
import { dbTests, reset, setupTestDb, teardownTestDb } from "../../test/db-harness.js";
import { insertMarketplace, insertReexecutor, insertSubmission } from "../../test/db-fixtures.js";
import { db, setDb } from "../../db.js";
import { escrowGateAsKeeper } from "../../chain/clients.js";
import { buildApp } from "../../app.js";

// The list reads the voting rules from the contract; answer for it.
escrowGateAsKeeper.get_config = (async () => ({
  result: { reexecutor_allowlist: false, min_stake_floor: 1n },
})) as unknown as typeof escrowGateAsKeeper.get_config;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joined_at = new Date("2026-01-01T00:00:00Z");

let app: Awaited<ReturnType<typeof buildApp>>;
before(async () => {
  if (!dbTests.skip) await setupTestDb();
  app = await buildApp();
  await app.ready();
});
after(async () => {
  await app.close();
  if (!dbTests.skip) await teardownTestDb();
});

/** Five re-executors, the first four tied on stake and join time and inserted
 * highest id first, so only the id in the ordering fixes their order. */
beforeEach(async () => {
  if (dbTests.skip) return;
  await reset();
  for (const n of [4, 3, 2, 1]) await insertReexecutor({ id: id(n), joined_at });
  await insertReexecutor({ id: id(5), stake_amount: "1000", joined_at });
  // A stake transaction that was never signed: not a re-executor, not counted.
  await insertReexecutor({ id: id(6), stake_amount: "0", active: false, joined_at });
});

async function list(query = "") {
  const res = await app.inject({ method: "GET", url: `/v1/reexecutors${query}` });
  type Row = { id: string; stats: { attested: number } };
  const rows = res.statusCode === 200 ? (res.json() as Row[]) : [];
  return { res, rows, ids: rows.map((r) => r.id) };
}

test("GET /v1/reexecutors refuses bad limit and offset values with 400", async () => {
  const bad = ["?limit=0", "?limit=-1", "?limit=201", "?limit=abc", "?limit=1.5", "?offset=-1", "?offset=x"];
  for (const query of bad) {
    assert.equal((await list(query)).res.statusCode, 400, query);
  }
});

test("pages follow one stable order and never overlap", dbTests, async () => {
  const pages = [];
  for (const offset of [0, 2, 4]) pages.push(await list(`?limit=2&offset=${offset}`));

  assert.deepEqual(pages.map((p) => p.ids), [[id(1), id(2)], [id(3), id(4)], [id(5)]]);
  for (const { res } of pages) assert.equal(res.headers["x-total-count"], "5");
  assert.equal(pages[1].res.headers["x-limit"], "2");
  assert.equal(pages[1].res.headers["x-offset"], "2");
});

test("without parameters a short list comes back whole", dbTests, async () => {
  const { res, ids } = await list();
  assert.deepEqual(ids, [1, 2, 3, 4, 5].map(id));
  assert.equal(res.headers["x-limit"], "50");
  assert.equal(res.headers["x-offset"], "0");
});

test("stats are queried for the ids on the returned page only", dbTests, async () => {
  const marketplaceId = await insertMarketplace();
  const submission = await insertSubmission(marketplaceId);
  await db
    .insertInto("replay")
    .values([id(1), id(3)].map((reexecutor_id) => ({
      submission_id: submission.id,
      reexecutor_id,
      status: "confirmed_onchain" as const,
      match: true,
    })))
    .execute();

  const replayQueries: string[] = [];
  const spy: KyselyPlugin = {
    transformQuery({ node }) {
      const text = JSON.stringify(node);
      if (text.includes('"name":"replay"')) replayQueries.push(text);
      return node;
    },
    async transformResult({ result }) {
      return result;
    },
  };
  const plain = db;
  setDb(plain.withPlugin(spy));
  try {
    const { rows } = await list("?limit=2&offset=2");
    assert.deepEqual(rows.map((r) => [r.id, r.stats.attested]), [[id(3), 1], [id(4), 0]]);
    assert.equal(replayQueries.length, 1);
    for (const n of [3, 4]) assert.ok(replayQueries[0].includes(id(n)), `stats query names ${n}`);
    for (const n of [1, 2, 5]) assert.ok(!replayQueries[0].includes(id(n)), `stats query skips ${n}`);

    await list("?limit=2&offset=40");
    assert.equal(replayQueries.length, 1, "an empty page needs no stats query");
  } finally {
    setDb(plain);
  }
});

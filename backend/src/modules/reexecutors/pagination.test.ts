import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import Fastify from "fastify";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { CompiledQuery, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from "kysely";
import { ZodError } from "zod";
import type { Database } from "@verity/db";

Object.assign(process.env, {
  SOROBAN_RPC_URL: "https://soroban-testnet.stellar.org",
  NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  ESCROW_GATE_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  ZK_VERIFIER_REGISTRY_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  BOND_ASSET_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  DATABASE_URL: "postgres://unused:unused@127.0.0.1:1/unused",
  KEEPER_SECRET_KEY: Keypair.random().secret(),
  SEP10_SIGNING_SECRET: Keypair.random().secret(),
  JWT_SECRET: "a".repeat(32),
  WEB_AUTH_DOMAIN: "localhost:3001",
  HOME_DOMAIN: "localhost",
});

const { reexecutorsRoutes } = await import("./routes.js");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** The list route's own SQL, run by a real engine (in-memory SQLite), so the
 * ordering, limit and offset are executed and not only matched as text. */
function listApp() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    create table reexecutor (id text primary key, stellar_account text, stake_amount numeric,
      stake_asset text, reputation_score numeric, active boolean, approved boolean,
      slashed_count integer, chain_stake_tx_hash text, last_seen_at text, joined_at text);
    create table submission (id text primary key, status text, resolution_method text);
    create table replay (id text, submission_id text, reexecutor_id text, status text, "match" boolean);
  `);
  const add = sqlite.prepare(
    `insert into reexecutor values (?, 'GACCOUNT', ?, 'native', 0, 1, 1, 0, null, null, '2026-01-01T00:00:00Z')`
  );
  // Rows 1 to 4 tie on stake and join time, and are inserted highest id first,
  // so only the id in the ordering puts them in a fixed order.
  for (const n of [4, 3, 2, 1]) add.run(id(n), 5000);
  add.run(id(5), 1000);
  // A stake transaction that was never signed: not a re-executor, not counted.
  add.run(id(6), 0);

  const queries: CompiledQuery[] = [];
  const connection = {
    async executeQuery<R>(query: CompiledQuery) {
      queries.push(query);
      const statement = sqlite.prepare(query.sql);
      // The Postgres compiler numbers its parameters $1, $2, ...
      const named = Object.fromEntries(
        query.parameters.map((value, i) => ["$" + (i + 1), value as string | number])
      );
      const rows = query.parameters.length ? statement.all(named) : statement.all();
      return { rows: rows.map((row) => ({ ...row })) as R[] };
    },
    async *streamQuery() {},
  };
  const db = new Kysely<Database>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createDriver: () => ({
        async init() {},
        async acquireConnection() {
          return connection;
        },
        async beginTransaction() {},
        async commitTransaction() {},
        async rollbackTransaction() {},
        async releaseConnection() {},
        async destroy() {},
      }),
    },
  });

  const app = Fastify();
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: err.message });
    return reply.code(500).send({ error: String(err) });
  });
  app.register(reexecutorsRoutes, {
    db,
    getGateConfig: async () => ({ reexecutor_allowlist: false, min_stake_floor: 1n }) as never,
  });

  const list = async (query = "") => {
    const res = await app.inject({ method: "GET", url: `/v1/reexecutors${query}` });
    const ids = res.statusCode === 200 ? (res.json() as Array<{ id: string }>).map((r) => r.id) : [];
    return { res, ids };
  };
  /** The ids each stats query was restricted to. */
  const statsFor = () =>
    queries.filter((q) => q.sql.includes('from "replay"')).map((q) => [...q.parameters]);
  return { app, list, statsFor, queries };
}

test("pages follow one stable order and never overlap", async () => {
  const { app, list } = listApp();
  const pages = [await list("?limit=2&offset=0"), await list("?limit=2&offset=2"), await list("?limit=2&offset=4")];

  assert.deepEqual(pages.map((p) => p.ids), [[id(1), id(2)], [id(3), id(4)], [id(5)]]);
  for (const { res } of pages) assert.equal(res.headers["x-total-count"], "5");
  assert.equal(pages[1].res.headers["x-limit"], "2");
  assert.equal(pages[1].res.headers["x-offset"], "2");
  await app.close();
});

test("without parameters a short list comes back whole", async () => {
  const { app, list } = listApp();
  const { res, ids } = await list();
  assert.deepEqual(ids, [1, 2, 3, 4, 5].map(id));
  assert.equal(res.headers["x-limit"], "50");
  assert.equal(res.headers["x-offset"], "0");
  await app.close();
});

test("stats are queried for the ids on the returned page only", async () => {
  const { app, list, statsFor } = listApp();
  await list("?limit=2&offset=2");
  assert.deepEqual(statsFor(), [[id(3), id(4)]]);
  await list("?limit=2&offset=40");
  assert.equal(statsFor().length, 1, "an empty page needs no stats query");
  await app.close();
});

test("bad limit and offset values are refused with 400 before any query", async () => {
  const { app, list, queries } = listApp();
  const bad = ["?limit=0", "?limit=-1", "?limit=201", "?limit=abc", "?limit=1.5", "?offset=-1", "?offset=x"];
  for (const query of bad) {
    assert.equal((await list(query)).res.statusCode, 400, query);
  }
  assert.equal(queries.length, 0);
  assert.equal((await list("?limit=200")).res.statusCode, 200);
  await app.close();
});

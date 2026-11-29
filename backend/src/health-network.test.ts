import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { Keypair, Networks, StrKey } from "@stellar/stellar-sdk";
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from "kysely";
import type { Database } from "@verity/db";

// /health against a stubbed RPC and database: only the network check varies.
Object.assign(process.env, {
  SOROBAN_RPC_URL: "https://soroban-testnet.stellar.org", // never contacted
  NETWORK_PASSPHRASE: Networks.TESTNET,
  ESCROW_GATE_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  ZK_VERIFIER_REGISTRY_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  BOND_ASSET_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  DATABASE_URL: "postgres://unused:unused@127.0.0.1:1/unused",
  KEEPER_SECRET_KEY: Keypair.random().secret(),
  JWT_SECRET: "j".repeat(32),
  WEB_AUTH_DOMAIN: "localhost:3001",
  HOME_DOMAIN: "localhost",
  RUN_WORKERS: "false",
});

const { buildApp } = await import("./app.js");
const { server } = await import("./chain/rpc.js");
const { db } = await import("./db.js");

after(() => db.destroy());

/** Answers every query with no rows. */
const emptyDb = new Kysely<Database>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (database) => new PostgresIntrospector(database),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

async function health(t: TestContext, getNetwork: () => Promise<{ passphrase: string }>) {
  t.mock.method(db, "getExecutor", () => emptyDb.getExecutor());
  t.mock.method(db, "selectFrom", emptyDb.selectFrom.bind(emptyDb));
  t.mock.method(server, "getLatestLedger", async () => ({ sequence: 100 }));
  t.mock.method(server, "getNetwork", getNetwork);
  // A new app each time: readiness is cached per app.
  const app = await buildApp();
  const res = await app.inject({ method: "GET", url: "/health" });
  await app.close();
  return { status: res.statusCode, checks: res.json().checks };
}

test("/health is 200 with checks.network true on the configured network", async (t) => {
  const { status, checks } = await health(t, async () => ({ passphrase: Networks.TESTNET }));
  assert.equal(status, 200);
  assert.equal(checks.network, true);
});

test("/health is 503 with checks.network false when the RPC serves another network", async (t) => {
  const { status, checks } = await health(t, async () => ({ passphrase: Networks.FUTURENET }));
  assert.equal(status, 503);
  assert.equal(checks.network, false);
  assert.equal(checks.rpc, true);
  assert.equal(checks.database, true);
});

test("/health is 503 with checks.network false when the RPC cannot say which network it serves", async (t) => {
  const { status, checks } = await health(t, async () => {
    throw new Error("unreachable");
  });
  assert.equal(status, 503);
  assert.equal(checks.network, false);
});

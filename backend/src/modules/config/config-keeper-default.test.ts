import assert from "node:assert/strict";
import test from "node:test";
import { Keypair, StrKey } from "@stellar/stellar-sdk";

// No ATTESTATION_SIGNING_SECRET here: the backend signs attestations with the
// keeper key, so that is the key it has to publish. The environment is read
// once per process, hence a file of its own beside config.test.ts.
const keeper = Keypair.random();

Object.assign(process.env, {
  SOROBAN_RPC_URL: "https://soroban-testnet.stellar.org",
  NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  ESCROW_GATE_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  ZK_VERIFIER_REGISTRY_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  BOND_ASSET_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  DATABASE_URL: "postgres://unused:unused@127.0.0.1:1/unused",
  KEEPER_SECRET_KEY: keeper.secret(),
  // Empty counts as unset, and keeps a developer's backend/.env out of it.
  ATTESTATION_SIGNING_SECRET: "",
  SEP10_SIGNING_SECRET: Keypair.random().secret(),
  JWT_SECRET: "a".repeat(32),
  WEB_AUTH_DOMAIN: "localhost:3001",
  HOME_DOMAIN: "localhost",
});

const { escrowGateAsKeeper } = await import("../../chain/clients.js");
const { buildApp } = await import("../../app.js");

(escrowGateAsKeeper as any).get_config = async () => ({
  result: {
    min_stake_floor: 1n,
    quorum_min_reexecutors: 3,
    quorum_supermajority_bps: 6600,
    agent_bond_min_bps: 500,
    challenger_bond_min_bps: 500,
    window_tier_small_ceiling: 1n,
    window_tier_small_s: 600n,
    window_tier_large_s: 600n,
    slash_split_challenger_bps: 2000,
    reexecutor_slash_bps: 1000,
    reexecutor_allowlist: true,
  },
});

test("without a separate secret, /v1/config and stellar.toml publish the keeper key", async () => {
  const app = await buildApp();

  const config = await app.inject({ method: "GET", url: "/v1/config" });
  assert.equal(config.statusCode, 200);
  assert.equal(config.json().attestation_signing_key, keeper.publicKey());

  const toml = await app.inject({ method: "GET", url: "/.well-known/stellar.toml" });
  assert.ok(toml.body.split("\n").includes(`VERITY_ATTESTATION_SIGNING_KEY="${keeper.publicKey()}"`), toml.body);
});

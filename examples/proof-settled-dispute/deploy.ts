/**
 * Deploys EscrowGate v2 with a real RISC Zero verifier to TESTNET and writes
 * deployments/testnet-v2.json. Always creates new contracts.
 *
 *   (cd contracts && stellar contract build --locked)
 *   VERITY_DEPLOYER_SECRET=S... pnpm --filter @verity/example-proof-settled-dispute run deploy
 *
 * The deployer becomes the admin of the gate and the registry, and the treasury.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Address, Asset, Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { Operation, PASSPHRASE, RPC_URL, send, sendOp } from "./chain.ts";

const ROOT = new URL("../../", import.meta.url);
const OUT = new URL("deployments/testnet-v2.json", ROOT);
if (existsSync(OUT) && !process.argv.includes("--force")) {
  throw new Error("deployments/testnet-v2.json exists. Pass --force to deploy new contracts and replace it.");
}
const secret = process.env.VERITY_DEPLOYER_SECRET;
if (!secret) throw new Error("set VERITY_DEPLOYER_SECRET to a funded testnet account");
const deployer = Keypair.fromSecret(secret);
const admin = new Address(deployer.publicKey());

const proof = JSON.parse(readFileSync(new URL("prover/proofs/spike.proof.json", ROOT), "utf8"));
const BUILT = "contracts/target/wasm32v1-none/release";
const wasmHashes: Record<string, string> = {};

async function deploy(name: string, path: string, constructorArgs: ReturnType<typeof nativeToScVal>[]): Promise<string> {
  const wasm = readFileSync(new URL(path, ROOT));
  const wasmHash = createHash("sha256").update(wasm).digest();
  wasmHashes[name] = wasmHash.toString("hex");
  await sendOp(deployer, Operation.uploadContractWasm({ wasm }));
  const created = await sendOp(
    deployer,
    Operation.createCustomContract({ address: admin, wasmHash, salt: randomBytes(32), constructorArgs }),
  );
  console.log(`${name} ${created.value} (tx ${created.hash})`);
  return String(created.value);
}

// The values deploy_testnet.sh gives a dev deployment: 10-minute windows, 5%
// deposits, a fifth of a lost deposit to the challenger.
const config = nativeToScVal(
  {
    min_stake_floor: 5_000_000_000n,
    quorum_min_reexecutors: 3,
    quorum_supermajority_bps: 6600,
    agent_bond_min_bps: 500,
    challenger_bond_min_bps: 500,
    window_tier_small_ceiling: 1_000_000_000_000n,
    window_tier_small_s: 600n,
    window_tier_large_s: 600n,
    slash_split_challenger_bps: 2000,
    reexecutor_slash_bps: 1000,
    voter_reward_bps: 1000,
    reexecutor_allowlist: true,
  },
  {
    type: {
      min_stake_floor: ["symbol", "i128"],
      quorum_min_reexecutors: ["symbol", "u32"],
      quorum_supermajority_bps: ["symbol", "u32"],
      agent_bond_min_bps: ["symbol", "u32"],
      challenger_bond_min_bps: ["symbol", "u32"],
      window_tier_small_ceiling: ["symbol", "i128"],
      window_tier_small_s: ["symbol", "u64"],
      window_tier_large_s: ["symbol", "u64"],
      slash_split_challenger_bps: ["symbol", "u32"],
      reexecutor_slash_bps: ["symbol", "u32"],
      voter_reward_bps: ["symbol", "u32"],
      reexecutor_allowlist: ["symbol", "bool"],
    },
  },
);

// The share of a lost deposit paid to whoever lands the settling proof.
const PROVER_REWARD_BPS = 1000;

const xlm = Asset.native().contractId(PASSPHRASE);
const verifier = await deploy("risc0_groth16_verifier", "contracts/escrow-gate-v2/testdata/groth16_verifier.wasm", []);
const registry = await deploy("zk_verifier_registry", `${BUILT}/zk_verifier_registry.wasm`, [admin.toScVal()]);
const gate = await deploy("escrow_gate_v2", `${BUILT}/escrow_gate_v2.wasm`, [
  admin.toScVal(),
  new Address(xlm).toScVal(),
  config,
  new Address(registry).toScVal(),
  nativeToScVal(PROVER_REWARD_BPS, { type: "u32" }),
  // Votes need no ML-DSA signature.
  nativeToScVal(false),
]);
const escrow = await deploy("example_marketplace_escrow", `${BUILT}/example_marketplace_escrow.wasm`, [
  new Address(gate).toScVal(),
]);

const symbol = (s: string) => nativeToScVal(s, { type: "symbol" });
await send(deployer, registry, "register_verifier", admin.toScVal(), symbol("risc0_g16"), new Address(verifier).toScVal());
await send(
  deployer,
  gate,
  "register_task_program",
  admin.toScVal(),
  nativeToScVal(Buffer.from(proof.image_id, "hex"), { type: "bytes" }),
  symbol("valuation"),
);

writeFileSync(
  OUT,
  `${JSON.stringify(
    {
      deployment: "testnet-v2",
      public: false,
      network: "testnet",
      network_passphrase: PASSPHRASE,
      rpc_url: RPC_URL,
      escrow_gate_v2_contract_id: gate,
      zk_verifier_registry_contract_id: registry,
      risc0_groth16_verifier_contract_id: verifier,
      example_marketplace_escrow_contract_id: escrow,
      bond_asset: "native",
      bond_asset_sac_address: xlm,
      deployer_public_key: deployer.publicKey(),
      prover_reward_bps: PROVER_REWARD_BPS,
      task_programs: { valuation: proof.image_id },
      wasm_sha256: wasmHashes,
      deployed_at: `${new Date().toISOString().slice(0, 19)}Z`,
    },
    null,
    2,
  )}\n`,
);
console.log("wrote deployments/testnet-v2.json");

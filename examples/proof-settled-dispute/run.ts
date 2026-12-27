/**
 * An AI agent is paid to value an asset. It cheats, and a mathematical proof,
 * checked on Stellar TESTNET, takes its deposit and refunds the buyer. Then an
 * honest agent is challenged, and the same proof clears it. Nobody votes.
 *
 *   pnpm demo:proof
 *
 * Uses throwaway accounts and the contracts in deployments/testnet-v2.json.
 * The proofs are the recorded ones in prover/proofs: making one takes about 15
 * minutes, checking it takes one transaction. The market data is synthetic.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { Address, nativeToScVal, xdr, type Keypair } from "@stellar/stellar-sdk";
import { funded, read, send, sendRefused } from "./chain.ts";

const ROOT = new URL("../../", import.meta.url);
const json = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), "utf8"));
const net = json("deployments/testnet-v2.json");
const proof = json("prover/proofs/spike.proof.json");
const otherProof = json("prover/proofs/calm.proof.json");
const claims = json("prover/fixtures/valuation/claims.json").spike;
const GATE: string = net.escrow_gate_v2_contract_id;
const ESCROW: string = net.example_marketplace_escrow_contract_id;
const XLM: string = net.bond_asset_sac_address;

// The contracts in deployments/testnet-v2.json are older than two arguments: the program an
// escrow pins (#691) and the account paid for a proof (#687). deploy.ts records the prover's
// share, so a deployment that has it takes both.
const OLDER = net.prover_reward_bps === undefined;

const ONE = 10_000_000n;
const JOB = 100n * ONE;
const DEPOSIT = 5n * ONE;

const address = (k: Keypair) => new Address(k.publicKey()).toScVal();
const contract = (id: string) => new Address(id).toScVal();
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" });
const hex = (h: string) => nativeToScVal(Buffer.from(h, "hex"), { type: "bytes" });
const variant = (name: string) => xdr.ScVal.scvVec([nativeToScVal(name, { type: "symbol" })]);
const xlm = (n: bigint) => `${Number(n) / Number(ONE)} XLM`;
const price = (v: string) => `$${(Number(v) / 1e7).toFixed(2)}`;

const steps: { title: string; ok: boolean; detail: string; hash?: string; failedHash?: string }[] = [];
const record = (title: string, ok: boolean, detail: string, tx: { hash?: string; failedHash?: string } = {}) => {
  steps.push({ title, ok, detail, ...tx });
  console.log(`[${steps.length}] ${title} -> ${ok ? "ok" : "UNEXPECTED"}: ${detail}`);
  if (tx.hash) console.log(`     tx ${tx.hash}`);
  if (tx.failedHash) console.log(`     refused tx ${tx.failedHash}`);
};

const [buyer, cheater, honest, challenger, watcher] = await Promise.all([funded(), funded(), funded(), funded(), funded()]);
const balance = async (who: string) => (await read(watcher.publicKey(), XLM, "balance", contract(who))) as bigint;
const verdictOf = async (id: bigint) => {
  const s = (await read(watcher.publicKey(), GATE, "get_submission", u64(id))) as Record<string, unknown>;
  return { verdict: String(s.verdict), method: String(s.resolution_method) };
};

/** The buyer locks the pay, the agent claims a value with a deposit, and the challenger disputes it. */
async function disputedJob(agent: Keypair, claim: { value: string; output_hash: string }, label: string) {
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 86_400);
  const locked = await send(
    buyer, ESCROW, "create_escrow",
    address(buyer), address(agent), contract(XLM), i128(JOB), i128(JOB), hex(proof.input_hash),
    ...(OLDER ? [] : [hex(proof.image_id)]), u64(deadline),
  );
  const escrowId = locked.value as bigint;
  record("buyer locks the pay for one valuation", true, xlm(JOB), locked);

  const ref = (await read(buyer.publicKey(), ESCROW, "escrow_ref", u64(escrowId))) as Uint8Array;
  const submitted = await send(
    agent, GATE, "submit",
    address(agent), nativeToScVal(Buffer.from(ref), { type: "bytes" }), i128(JOB), variant("Deterministic"),
    hex(proof.input_hash), hex(claim.output_hash), i128(DEPOSIT), hex(proof.image_id),
  );
  const id = submitted.value as bigint;
  record(`${label} claims the asset is worth ${price(claim.value)}`, true, `with a ${xlm(DEPOSIT)} deposit`, submitted);

  const challenged = await send(challenger, GATE, "open_challenge", address(challenger), u64(id), i128(DEPOSIT));
  record("a challenger disputes it", true, `with a ${xlm(DEPOSIT)} deposit`, challenged);
  return { id, escrowId };
}

const prover = OLDER ? [] : [address(watcher)];
const settleArgs = (id: bigint, seal: string, journal: string) => [u64(id), hex(seal), hex(journal), ...prover];
const altered = (h: string) => h.slice(0, -2) + (parseInt(h.slice(-2), 16) ^ 1).toString(16).padStart(2, "0");

// 1. The cheater
const cheat = await disputedJob(cheater, claims.inflated, "the cheating agent");
const good = settleArgs(cheat.id, proof.soroban.seal, proof.journal);
record("a proof with one bit changed is refused", true, "ProofRejected (#52)", {
  failedHash: await sendRefused(watcher, GATE, "resolve_challenge_with_proof", good, settleArgs(cheat.id, altered(proof.soroban.seal), proof.journal), 52),
});
record("a real proof about other data is refused", true, "JournalInputMismatch (#75)", {
  failedHash: await sendRefused(watcher, GATE, "resolve_challenge_with_proof", good, settleArgs(cheat.id, otherProof.soroban.seal, otherProof.journal), 75),
});

let before = { challenger: await balance(challenger.publicKey()), treasury: await balance(net.deployer_public_key) };
const slashed = await send(watcher, GATE, "resolve_challenge_with_proof", ...good);
let now = await verdictOf(cheat.id);
const won = (await balance(challenger.publicKey())) - before.challenger;
const toTreasury = (await balance(net.deployer_public_key)) - before.treasury;
record(
  `the proof shows the real answer is ${price(claims.honest.value)}`,
  now.verdict === "Slashed" && now.method === "ZkProof" && won === DEPOSIT + DEPOSIT / 5n,
  `${now.verdict} by ${now.method}: the cheater's ${xlm(DEPOSIT)} deposit is gone, ${xlm(won - DEPOSIT)} of it to the challenger and ${xlm(toTreasury)} to the treasury`,
  slashed,
);

let start = await balance(buyer.publicKey());
const refunded = await send(watcher, ESCROW, "release", u64(cheat.escrowId), u64(cheat.id));
record("the buyer gets the pay back", (await balance(buyer.publicKey())) - start === JOB, xlm(JOB), refunded);

// 2. The honest agent
const fair = await disputedJob(honest, claims.honest, "an honest agent");
start = await balance(honest.publicKey());
const cleared = await send(watcher, GATE, "resolve_challenge_with_proof", ...settleArgs(fair.id, proof.soroban.seal, proof.journal));
now = await verdictOf(fair.id);
const returned = (await balance(honest.publicKey())) - start;
record(
  "the same proof clears the honest agent",
  now.verdict === "Verified" && now.method === "ZkProof" && returned > DEPOSIT,
  `${now.verdict} by ${now.method}: it gets ${xlm(returned)}, its deposit plus the challenger's`,
  cleared,
);
start = await balance(honest.publicKey());
const paid = await send(watcher, ESCROW, "release", u64(fair.escrowId), u64(fair.id));
record("the honest agent is paid", (await balance(honest.publicKey())) - start === JOB, xlm(JOB), paid);

const failed = steps.filter((s) => !s.ok).length;
if (process.argv.includes("--record")) {
  const run = { network: "testnet", at: new Date().toISOString(), escrow_gate_v2: GATE, verifier: net.risc0_groth16_verifier_contract_id, steps };
  writeFileSync(new URL("testnet-run.json", import.meta.url), `${JSON.stringify(run, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`);
}
console.log(failed ? `${failed} step(s) unexpected` : `all ${steps.length} steps as expected`);
process.exit(failed ? 1 : 0);

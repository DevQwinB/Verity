/**
 * Submits deterministic work on a running deployment (`pnpm dev`), waits for
 * the verdict and verifies the signed attestation. It sends a real testnet
 * transaction and locks a real testnet bond.
 *
 *   AGENT_SECRET_KEY   a funded testnet account (required)
 *   VERITY_API_URL     default http://localhost:3001
 *   VERITY_DEPLOYMENT  default testnet: deployments/<name>.json
 *   TRUSTED_ATTESTATION_PUBLIC_KEY  overrides the record's attestation signer
 */
import { readFileSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { VerityClient, verifyAttestation } from "../src/index.js";

async function main() {
  const secret = process.env.AGENT_SECRET_KEY;
  if (!secret) throw new Error("Set AGENT_SECRET_KEY to a funded testnet account's secret key");

  // What to trust comes from the deployment record, never from the API that is
  // being checked: neither /v1/config nor the attestation's own `signer`.
  const name = process.env.VERITY_DEPLOYMENT ?? "testnet";
  const deployment = JSON.parse(
    readFileSync(new URL(`../../../deployments/${name}.json`, import.meta.url), "utf8")
  ) as {
    network_passphrase: string;
    escrow_gate_contract_id: string;
    keeper_public_key?: string;
    attestation_public_key?: string;
  };
  const trustedSigner =
    process.env.TRUSTED_ATTESTATION_PUBLIC_KEY ??
    deployment.attestation_public_key ??
    deployment.keeper_public_key;
  if (!trustedSigner) throw new Error(`deployments/${name}.json names no attestation signer`);

  const client = new VerityClient({
    apiUrl: process.env.VERITY_API_URL ?? "http://localhost:3001",
    signer: Keypair.fromSecret(secret),
    networkPassphrase: deployment.network_passphrase,
    escrowGateContractId: deployment.escrow_gate_contract_id,
  });

  const submission = await client.submit({
    escrowRef: `sdk-example-${Date.now()}`,
    taskType: "deterministic",
    input: { n: 21 },
    // A function body: re-executors run it as (function(input){ ... })(input).
    functionSource: "return { doubled: input.n * 2 };",
    claimedOutput: { doubled: 42 },
    escrowValue: "100000000", // 10 XLM
    bondAmount: "50000000", // 5 XLM
  });
  console.log(`Submitted ${submission.id} (tx ${submission.txHash})`);

  console.log("Waiting for the re-executors' verdict...");
  const { submission: settled } = await client.waitForVerdict(submission.id, { timeoutMs: 15 * 60_000 });
  console.log(`Verdict: ${settled.status}`);

  const attestation = await client.waitForAttestation(submission.id, { timeoutMs: 5 * 60_000 });
  const payload = verifyAttestation(attestation, {
    trustedSigner,
    networkPassphrase: deployment.network_passphrase,
    escrowGateContractId: deployment.escrow_gate_contract_id,
    submissionId: submission.id,
  });
  console.log(`Attestation verified: ${payload.claim?.verdict}`);
}

main().catch((err) => {
  console.error("SDK submit example failed:", err);
  process.exit(1);
});

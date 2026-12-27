# A dispute settled by a proof

An AI agent is paid to value an asset. It claims a price 100 times too high. A challenger
disputes it, and a mathematical proof of the right answer, checked by a contract on Stellar
testnet, takes the agent's deposit and refunds the buyer. Then an honest agent is challenged
and the same proof clears it. Nobody votes and nobody decides.

```bash
pnpm install
pnpm demo:proof     # no keys or accounts needed, about two minutes
```

Uses the contracts in [`deployments/testnet-v2.json`](../../deployments/testnet-v2.json).
[`testnet-run.json`](testnet-run.json) is a recorded run (`pnpm demo:proof --record`).

**The testnet contracts were built from an earlier commit**, [`e2c91ea`](https://github.com/DevQwinB/Verity/commit/e2c91ea17cf36f1ee42c70653b84be8dd55af4e4).
Changes to EscrowGate v2 merged since then, such as paying whoever brings the proof (#503), are in the
source and its tests but not in this deployment or in the recorded run.

## What is real and what is not

- **Real:** the contracts, every transaction, and both proofs, checked on the network by
  [Nethermind's RISC Zero verifier](https://github.com/NethermindEth/stellar-risc0-verifier).
- **Recorded earlier:** the proofs, in [`prover/proofs/`](../../prover/proofs/). Making one
  takes about 15 minutes on a large machine. Checking it takes one transaction.
- **Made up:** the market data, and the agents, which are test accounts and not AI models.
- **Not shown:** that the input data was genuine. A proof covers the calculation only. It
  works for tasks whose program was reviewed and registered first
  ([limits](../../docs/PROOF_SETTLED_DISPUTES.md#8-trust-assumptions-and-limits)).
- The verifier's parameters were changed to match this prover's version, as
  [described here](../../contracts/escrow-gate-v2/testdata/README.md). No audit, no mainnet.

## Deploy your own copy

`deploy.ts` says how. The deployer becomes the admin: it registers which programs new jobs
may use. It cannot change the outcome of a dispute.

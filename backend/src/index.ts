import { buildApp } from "./app.js";
import { assertBondAssetMatchesGate } from "./chain/bond-asset.js";
import { escrowGateAsKeeper } from "./chain/clients.js";
import { env } from "./config/env.js";
import { db } from "./db.js";
import { assertRpcNetwork, server } from "./chain/rpc.js";
import { startIndexer, waitForInFlightFinalizes } from "./workers/indexer.js";
import { startScheduler } from "./workers/scheduler.js";
import { assertContractMatch } from "./workers/contract-guard.js";

async function main() {
  const app = await buildApp();
  // First: every later chain read means nothing if the RPC serves another network.
  await assertRpcNetwork({
    read: async () => (await server.getNetwork()).passphrase,
    expected: env.NETWORK_PASSPHRASE,
    warn: (message) => app.log.warn(message),
  });
  // Before anything is served: a backend configured for another token than
  // the gate takes would tell every client to approve the wrong one.
  await assertBondAssetMatchesGate({
    read: async () => (await escrowGateAsKeeper.get_bond_asset()).result,
    configured: env.BOND_ASSET_CONTRACT_ID,
    gateId: env.ESCROW_GATE_CONTRACT_ID,
    warn: (message) => app.log.warn(message),
  });
  // Also before anything is served, and before the indexer can create a cursor.
  // An API-only instance writes nothing chain-derived, so it is not blocked.
  if (env.RUN_WORKERS) {
    await assertContractMatch(env.ESCROW_GATE_CONTRACT_ID, {
      logger: app.log,
      exit: async (code) => {
        await app.close().catch((err) => app.log.error(err));
        await db.destroy().catch((err) => app.log.error(err));
        process.exit(code);
      },
    });
  }
  await app.listen({ port: env.PORT, host: "0.0.0.0" });

  // The indexer owns the chain cursor and the scheduler signs with the keeper
  // account; two processes doing either would race. RUN_WORKERS=false makes
  // this an API-only instance beside the one that runs them.
  const workers = env.RUN_WORKERS ? [startIndexer(), startScheduler()] : [];
  if (!env.RUN_WORKERS) app.log.info("RUN_WORKERS=false: serving the API only, no indexer or keeper");

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    app.log.info(`${signal} received, shutting down`);
    for (const worker of workers) worker.stop();
    await app.close().catch((err) => app.log.error(err));
    // Bounded: a container gets ten seconds to stop. What is cut off here is
    // retried by the scheduler after the restart.
    const unfinished = await waitForInFlightFinalizes(8_000);
    if (unfinished.length > 0) {
      app.log.warn(`shutting down with early finalize still running for submission(s) ${unfinished.join(", ")}`);
    }
    await db.destroy().catch((err) => app.log.error(err));
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

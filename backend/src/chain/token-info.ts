import { Env } from "../config/env.js";
import { server } from "./rpc.ts";
import { keeperPublicKey } from "./keeper.js";
import { BASE_FEE, Contract, TransactionBuilder, rpc, scValToNative } from "@stellar/stellar-sdk";

let cachedTokenInfo: { contract_id: string; symbol: string; decimals: number } | null = null;

/** Clears the cached token info so the next read re-fetches from the chain. */
export function resetTokenInfoCache(): void {
  cachedTokenInfo = null;
}

/** Simulates a read-only call to the given contract method and returns its ScVal. */
async function simulateRead(contractId: string, method: string): Promise<unknown> {
  const account = await server.getAccount(keeperPublicKey);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: env.NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(contractId).call(method))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim) || !sim.result) {
    throw new Error(`simulate ${method} on ${contractId} failed`);
  }
  return scValToNative(sim.result.retval);
}

/**
 * Reads the symbol and decimals of the given contract ID by simulating calls
 * to `symbol()` and `decimals()` on that contract. Returns the first
 * successful read, caching the result for the whole process lifetime. Falls
 * back to the native configuration when the read fails.
 */
export async function readTokenInfo(contractId: string): Promise<{
  contract_id: string;
  symbol: string;
  decimals: number;
}> {
  if (cachedTokenInfo !== null && cachedTokenInfo.contract_id === contractId) {
    return cachedTokenInfo;
  }

  try {
    const symbol = await simulateRead(contractId, "symbol");
    const decimals = await simulateRead(contractId, "decimals");
    cachedTokenInfo = {
      contract_id: contractId,
      symbol: String(symbol),
      decimals: Number(decimals),
    };
  } catch (err) {
    console.warn(
      `Could not read bond asset ${contractId}: ${String(err)}`,
    );
    cachedTokenInfo = { contract_id: contractId, symbol: "native", decimals: 7 };
  }

  return cachedTokenInfo;
}

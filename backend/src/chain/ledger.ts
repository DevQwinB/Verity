import { server } from "./rpc.js";
import { TransientError } from "../workers/transient.js";

/** Where ledger facts are read from; the database-backed tests replace it. */
export const ledgerSource = {
  getLedgers: (request: Parameters<typeof server.getLedgers>[0]) => server.getLedgers(request),
  getTransaction: (hash: string) => server.getTransaction(hash),
};

/** The hash of ledger `sequence`. Every failure is transient: carrying on
 * without the hash would leave the assignment seed predictable, and skipping
 * the event that needed it would lose the submission. */
export async function ledgerHashOf(sequence: number): Promise<string> {
  let ledger: { sequence: number; hash: string } | undefined;
  try {
    ledger = (await ledgerSource.getLedgers({ startLedger: sequence, pagination: { limit: 1 } })).ledgers[0];
  } catch (err) {
    throw new TransientError(`could not read ledger ${sequence}`, { cause: err });
  }
  if (!ledger || ledger.sequence !== sequence || !ledger.hash) {
    throw new TransientError(`the RPC did not return ledger ${sequence}`);
  }
  return ledger.hash;
}

/** The ledger a successful transaction is in. */
export async function ledgerOfTransaction(hash: string): Promise<number> {
  let tx;
  try {
    tx = await ledgerSource.getTransaction(hash);
  } catch (err) {
    throw new TransientError(`could not read transaction ${hash}`, { cause: err });
  }
  if (tx.status !== "SUCCESS") throw new TransientError(`transaction ${hash} is ${tx.status} on the RPC`);
  return tx.ledger;
}

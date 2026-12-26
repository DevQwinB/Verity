/** The few testnet calls the demo and the deploy script share. */
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import {
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";

// Node gives each address 250 ms to connect, which fails on a slow link.
setDefaultAutoSelectFamilyAttemptTimeout(5_000);

export const RPC_URL = process.env.VERITY_RPC_URL ?? "https://soroban-testnet.stellar.org";
export const PASSPHRASE = Networks.TESTNET;
export const server = new rpc.Server(RPC_URL);

/** Runs a read again when the network drops it. Never used to send: a payment that seemed to fail may have landed. */
export async function retryRead<T>(read: () => Promise<T>, tries = 5, waitMs = 1500): Promise<T> {
  for (let left = tries - 1; ; left--) {
    try {
      return await read();
    } catch (err) {
      if (left <= 0) throw err;
      await new Promise((done) => setTimeout(done, waitMs));
    }
  }
}

/** A throwaway account with test XLM. */
export async function funded(): Promise<Keypair> {
  const key = Keypair.random();
  const res = await retryRead(() => fetch(`https://friendbot.stellar.org/?addr=${key.publicKey()}`));
  // 400 means a retried request finds the account already funded.
  if (!res.ok && res.status !== 400) throw new Error(`friendbot answered ${res.status}`);
  return key;
}

export async function build(source: string, op: xdr.Operation): Promise<Transaction> {
  const account = await retryRead(() => server.getAccount(source));
  return new TransactionBuilder(account, { fee: "1000000", networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(120)
    .build();
}

export interface Landed {
  readonly hash: string;
  readonly ok: boolean;
  readonly value: unknown;
}

async function submit(tx: Transaction, signer: Keypair): Promise<Landed> {
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`the network rejected transaction ${sent.hash}`);
  const done = await retryRead(() => server.pollTransaction(sent.hash, { attempts: 40 }));
  if (done.status === "NOT_FOUND") throw new Error(`transaction ${sent.hash} did not land`);
  const ok = done.status === "SUCCESS";
  return { hash: sent.hash, ok, value: ok && done.returnValue ? scValToNative(done.returnValue) : undefined };
}

/** Simulates, signs and sends one operation. Throws unless it succeeds. */
export async function sendOp(signer: Keypair, op: xdr.Operation): Promise<Landed> {
  const raw = await build(signer.publicKey(), op);
  const landed = await submit(await retryRead(() => server.prepareTransaction(raw)), signer);
  if (!landed.ok) throw new Error(`transaction ${landed.hash} failed`);
  return landed;
}

export const send = (signer: Keypair, contract: string, method: string, ...args: xdr.ScVal[]) =>
  sendOp(signer, new Contract(contract).call(method, ...args));

/** Reads a contract without sending anything. */
export async function read(source: string, contract: string, method: string, ...args: xdr.ScVal[]): Promise<unknown> {
  const tx = await build(source, new Contract(contract).call(method, ...args));
  const sim = await retryRead(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return sim.result ? scValToNative(sim.result.retval) : undefined;
}

/** Contract error codes in a failed transaction's diagnostics. */
async function failureCodes(hash: string): Promise<number[]> {
  const body = { jsonrpc: "2.0", id: 1, method: "getTransaction", params: { hash, xdrFormat: "json" } };
  const res = await retryRead(() =>
    fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  );
  return [...(await res.text()).matchAll(/"error":\s*\{\s*"contract":\s*(\d+)/g)].map((m) => Number(m[1]));
}

/**
 * Sends a call the contract refuses, so the network records the failure. A
 * refusal cannot be simulated into a transaction, so it borrows the resources of
 * `accepted`, a call to the same method that would work. Checks that it failed
 * with `code`: a transaction can also fail for its fee, which proves nothing.
 */
export async function sendRefused(
  signer: Keypair,
  contract: string,
  method: string,
  accepted: xdr.ScVal[],
  refused: xdr.ScVal[],
  code: number,
): Promise<string> {
  const call = new Contract(contract);
  const sim = await retryRead(async () =>
    server.simulateTransaction(await build(signer.publicKey(), call.call(method, ...accepted))),
  );
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error("the call to borrow resources from does not work");
  const account = await retryRead(() => server.getAccount(signer.publicKey()));
  const tx = new TransactionBuilder(account, {
    fee: String(1_000_000n + BigInt(sim.minResourceFee)),
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(call.call(method, ...refused))
    .setSorobanData(sim.transactionData.build())
    .setTimeout(120)
    .build();
  const landed = await submit(tx, signer);
  if (landed.ok) throw new Error(`the contract accepted what it should refuse: ${landed.hash}`);
  if (!(await failureCodes(landed.hash)).includes(code)) {
    throw new Error(`${landed.hash} failed for another reason than #${code}`);
  }
  return landed.hash;
}

export { Operation };

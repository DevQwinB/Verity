import { Address, FeeBumpTransaction, rpc, scValToNative, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { env } from "../config/env.js";
import { HttpError } from "../http-error.js";

export const server = new rpc.Server(env.SOROBAN_RPC_URL);

export interface GateCall {
  /** Account that pays for and authorises the transaction. */
  source: string;
  fn: string;
  args: unknown[];
  /** Hex transaction hash. It does not cover signatures, so it is the same
   * for the unsigned transaction this backend built and the signed one. */
  hash: string;
}

/** Decodes a transaction and requires it to be exactly one EscrowGate
 * contract call. The relay endpoints forward what a wallet signed; without
 * this they would forward any transaction at all on the caller's behalf. */
export function parseGateCall(signedXdr: string): GateCall {
  let tx;
  try {
    tx = TransactionBuilder.fromXDR(signedXdr, env.NETWORK_PASSPHRASE);
  } catch {
    throw new HttpError(400, "signed_transaction_xdr is not a valid transaction for this network");
  }
  if (tx instanceof FeeBumpTransaction) {
    throw new HttpError(400, "fee-bump transactions are not relayed");
  }
  if (tx.operations.length !== 1 || tx.operations[0].type !== "invokeHostFunction") {
    throw new HttpError(400, "transaction must be a single EscrowGate contract call");
  }
  const op = tx.operations[0];
  if (op.source && op.source !== tx.source) {
    throw new HttpError(400, "operation source must be the transaction source");
  }
  if (op.func.type !== "hostFunctionTypeInvokeContract") {
    throw new HttpError(400, "transaction must be a single EscrowGate contract call");
  }
  const invoke = op.func.invokeContract;
  const contract = Address.fromScAddress(invoke.contractAddress).toString();
  if (contract !== env.ESCROW_GATE_CONTRACT_ID) {
    throw new HttpError(400, "transaction does not call this deployment's EscrowGate contract");
  }
  return {
    source: tx.source,
    fn: invoke.functionName.toString(),
    args: invoke.args.map((a) => scValToNative(a)),
    hash: Buffer.from(tx.hash()).toString("hex"),
  };
}

/** Requires the signed transaction to be one of `fns` on EscrowGate, sent by
 * `account` and acting for `account` (every user-facing entrypoint takes the
 * acting address as its first argument).
 *
 * For contract accounts (C... addresses) per SEP-45 / sponsored transactions:
 * - `args[0]` must equal `expected.account`.
 * - The transaction has an auth entry signed by `expected.account`.
 * - The fee-paying transaction source may be any valid G... account. */
export function assertGateCall(
  signedXdr: string,
  expected: { account: string; fns: string[]; check?: (call: GateCall) => string | null }
): GateCall {
  const call = parseGateCall(signedXdr);
  if (!expected.fns.includes(call.fn)) {
    throw new HttpError(400, `this endpoint relays ${expected.fns.join(" / ")} only, not ${call.fn}`);
  }

  const isContractAccount = StrKey.isValidContract(expected.account);
  if (isContractAccount) {
    if (call.args[0] !== expected.account) {
      throw new HttpError(403, "transaction must act for the authenticated contract account");
    }

    const tx = TransactionBuilder.fromXDR(signedXdr, env.NETWORK_PASSPHRASE);
    if (!(tx instanceof FeeBumpTransaction) && tx.operations[0]?.type === "invokeHostFunction") {
      const op = tx.operations[0];
      const invoke = op.func.type === "hostFunctionTypeInvokeContract" ? op.func.invokeContract : null;
      const authEntries = (op.auth ?? []) as unknown[];
      const hasValidAuth = authEntries.some((entry) => {
        const e = entry as {
          credentials?: (() => unknown) | unknown;
          rootInvocation?: (() => unknown) | unknown;
        };
        const creds = (typeof e.credentials === "function" ? e.credentials() : e.credentials) as
          | {
              switch?: () => { name?: string };
              type?: string;
              address?: (() => { address?: (() => unknown) | unknown }) | { address?: (() => unknown) | unknown };
            }
          | undefined;
        const credType = typeof creds?.switch === "function" ? creds.switch()?.name : creds?.type;
        if (credType !== "sorobanCredentialsAddress") return false;

        const addrCreds = typeof creds?.address === "function" ? creds.address() : creds?.address;
        const scAddr = typeof addrCreds?.address === "function" ? addrCreds.address() : addrCreds?.address;
        if (!scAddr || Address.fromScAddress(scAddr as never).toString() !== expected.account) {
          return false;
        }

        // Bind the auth entry's rootInvocation to the exact contract call being relayed.
        if (!invoke) return false;
        const rootInv = (typeof e.rootInvocation === "function" ? e.rootInvocation() : e.rootInvocation) as
          | {
              function?: (() => unknown) | unknown;
            }
          | undefined;
        const fnObj = (typeof rootInv?.function === "function" ? rootInv.function() : rootInv?.function) as
          | {
              switch?: () => { name?: string };
              type?: string;
              contractFn?: (() => unknown) | unknown;
            }
          | undefined;
        const fnType = typeof fnObj?.switch === "function" ? fnObj.switch()?.name : fnObj?.type;
        if (fnType !== "sorobanAuthorizedFunctionTypeContractFn") return false;

        const contractFn = (typeof fnObj?.contractFn === "function" ? fnObj.contractFn() : fnObj?.contractFn) as
          | {
              contractAddress?: (() => unknown) | unknown;
              functionName?: (() => { toString(): string }) | { toString(): string };
              args?: (() => { toXDR(fmt: string): string }[]) | { toXDR(fmt: string): string }[];
            }
          | undefined;
        if (!contractFn) return false;

        const invContract =
          typeof contractFn.contractAddress === "function"
            ? contractFn.contractAddress()
            : contractFn.contractAddress;
        if (!invContract || Address.fromScAddress(invContract as never).toString() !== env.ESCROW_GATE_CONTRACT_ID) {
          return false;
        }

        const invFnName =
          typeof contractFn.functionName === "function"
            ? contractFn.functionName().toString()
            : contractFn.functionName?.toString();
        if (invFnName !== call.fn) return false;

        const invArgs = typeof contractFn.args === "function" ? contractFn.args() : contractFn.args ?? [];
        if (invArgs.length !== invoke.args.length) return false;
        return invArgs.every((arg, i) => arg.toXDR("base64") === invoke.args[i].toXDR("base64"));
      });

      if (!hasValidAuth) {
        throw new HttpError(403, `transaction missing valid SorobanAuthorizationEntry for ${expected.account}`);
      }
    } else {
      throw new HttpError(403, "transaction does not contain valid authorization for contract account");
    }
  } else {
    if (call.source !== expected.account || call.args[0] !== expected.account) {
      throw new HttpError(403, "transaction must be sent by, and act for, the authenticated account");
    }
  }

  const problem = expected.check?.(call) ?? null;
  if (problem) throw new HttpError(400, problem);
  return call;
}

export async function relaySignedXdr(
  signedXdr: string
): Promise<{ hash: string; status: "SUCCESS"; returnValue: unknown }> {
  const tx = TransactionBuilder.fromXDR(signedXdr, env.NETWORK_PASSPHRASE);
  const sendResult = await server.sendTransaction(tx);
  if (sendResult.status === "ERROR") {
    const code = sendResult.errorResult?.result.type ?? "unknown";
    throw new HttpError(422, `The network rejected the transaction (${code}).`);
  }
  if (sendResult.status === "TRY_AGAIN_LATER") {
    throw new HttpError(503, "The network did not accept the transaction right now; nothing was submitted. Sign and relay it again in a moment.");
  }
  const hash = sendResult.hash;
  const deadline = Date.now() + 45_000;
  // PENDING and DUPLICATE both mean this hash is (or already was) in flight,
  // so both fall through to polling for the result.
  let lastPollError: unknown;
  while (Date.now() < deadline) {
    let got;
    try {
      got = await server.getTransaction(hash);
    } catch (err) {
      // A transient RPC failure must not abort the wait: the transaction was
      // accepted and may confirm on the next poll.
      lastPollError = err;
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    if (got.status === "SUCCESS") {
      const returnValue = got.returnValue ? scValToNative(got.returnValue) : null;
      return { hash, status: "SUCCESS", returnValue };
    }
    if (got.status === "FAILED") {
      throw new HttpError(422, `Transaction ${hash} was included but failed on-chain.`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  if (lastPollError !== undefined) {
    console.error(`polling transaction ${hash} failed:`, lastPollError);
  }
  throw new HttpError(504, `Timed out waiting for transaction ${hash} to confirm. It may still land; check before retrying.`);
}

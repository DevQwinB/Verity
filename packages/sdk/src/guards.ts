import { Address, FeeBumpTransaction, TransactionBuilder, scValToNative } from "@stellar/stellar-sdk";

function parse(xdr: string, networkPassphrase: string) {
  const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
  if (tx instanceof FeeBumpTransaction) throw new Error("Refusing to sign a fee-bump transaction");
  return tx;
}

/**
 * A SEP-10 challenge is never executable: sequence number 0 and only
 * manageData operations. Checking that before signing means a wrong or hostile
 * API cannot pass off a payment as a login.
 */
export function assertSafeChallenge(xdr: string, networkPassphrase: string, account: string): void {
  const tx = parse(xdr, networkPassphrase);
  if (
    tx.sequence !== "0" ||
    tx.operations.length === 0 ||
    tx.operations.some((op) => op.type !== "manageData") ||
    tx.operations[0].source !== account
  ) {
    throw new Error("Refusing to sign: the API did not return a SEP-10 challenge for this account");
  }
}

export interface ExpectedSubmit {
  account: string;
  escrowGateContractId: string;
  escrowValue: string;
  inputHash: string;
  outputHash: string;
  bondAmount: string;
}

/**
 * The transaction to sign must be one EscrowGate `submit` call, from this
 * account, committing the artifacts and amounts that were asked for.
 * `escrow_ref` is not compared: the API derives its on-chain form.
 */
export function assertSubmitTransaction(xdr: string, networkPassphrase: string, expected: ExpectedSubmit): void {
  const refuse = (why: string): never => {
    throw new Error(`Refusing to sign: ${why}`);
  };
  const tx = parse(xdr, networkPassphrase);
  if (tx.source !== expected.account) refuse("the transaction source is not this account");
  const op = tx.operations[0];
  if (tx.operations.length !== 1 || op.type !== "invokeHostFunction") {
    return refuse("the transaction is not a single contract call");
  }
  if (op.source && op.source !== expected.account) refuse("the operation source is not this account");
  if (op.func.type !== "hostFunctionTypeInvokeContract") return refuse("the operation is not a contract call");
  const call = op.func.invokeContract;
  if (Address.fromScAddress(call.contractAddress).toString() !== expected.escrowGateContractId) {
    refuse("it does not call the expected EscrowGate contract");
  }
  if (call.functionName.toString() !== "submit") refuse("it does not call submit()");

  // submit(agent, escrow_ref, escrow_value, task_type, input_hash, output_hash, bond)
  const args = call.args.map((a) => scValToNative(a));
  const hex = (value: unknown) => Buffer.from(value as Uint8Array).toString("hex");
  if (
    args.length !== 7 ||
    args[0] !== expected.account ||
    String(args[2]) !== expected.escrowValue ||
    hex(args[4]) !== expected.inputHash ||
    hex(args[5]) !== expected.outputHash ||
    String(args[6]) !== expected.bondAmount
  ) {
    refuse("the submit() arguments differ from the requested submission");
  }
}

import { createHash } from "node:crypto";
import {
  Account,
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  rpc,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import jwt from "jsonwebtoken";
import { env, webAuthEndpoint } from "../config/env.js";
import { keeperKeypair } from "../chain/keeper.js";
import { server } from "../chain/rpc.js";
import { HttpError } from "../http-error.js";

const serverKeypair: Keypair = env.SEP10_SIGNING_SECRET
  ? Keypair.fromSecret(env.SEP10_SIGNING_SECRET)
  : keeperKeypair;

export interface Sep45Challenge {
  client_contract: string;
  server_account: string;
  home_domain: string;
  web_auth_domain?: string;
  nonce: string;
  issued_at: number;
  expires_at: number;
  server_signature: string;
}

export type ContractAuthVerifier = (
  entry: xdr.SorobanAuthorizationEntry,
  challenge: Sep45Challenge
) => Promise<void>;

function challengeSigningPayload(challenge: Omit<Sep45Challenge, "server_signature">): Buffer {
  const canonical = JSON.stringify({
    client_contract: challenge.client_contract,
    server_account: challenge.server_account,
    home_domain: challenge.home_domain,
    web_auth_domain: challenge.web_auth_domain ?? null,
    nonce: challenge.nonce,
    issued_at: challenge.issued_at,
    expires_at: challenge.expires_at,
  });
  return createHash("sha256").update(canonical).digest();
}

function getCredentialsSwitch(creds: unknown): string | undefined {
  if (!creds || typeof creds !== "object") return undefined;
  const c = creds as { switch?: () => { name?: string }; type?: string };
  if (typeof c.switch === "function") return c.switch()?.name;
  return c.type;
}

function getAddressCredentials(creds: unknown): { address?: unknown } | undefined {
  if (!creds || typeof creds !== "object") return undefined;
  const c = creds as { address?: (() => { address?: unknown }) | { address?: unknown } };
  if (typeof c.address === "function") return c.address();
  return c.address;
}

function getScAddress(addrCreds: unknown): xdr.ScAddress | undefined {
  if (!addrCreds || typeof addrCreds !== "object") return undefined;
  const a = addrCreds as { address?: (() => xdr.ScAddress) | xdr.ScAddress };
  if (typeof a.address === "function") return a.address();
  return a.address;
}

/**
 * Simulates the signed SorobanAuthorizationEntry against the contract account's
 * `__check_auth` via Soroban RPC to verify the contract signature.
 */
export async function defaultContractAuthVerifier(
  entry: xdr.SorobanAuthorizationEntry,
  challenge: Sep45Challenge
): Promise<void> {
  const sourceAccount = new Account(serverKeypair.publicKey(), "0");
  const invokeOp = Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(challenge.client_contract).toScAddress(),
        functionName: "__check_auth",
        args: [
          xdr.ScVal.scvBytes(challengeSigningPayload(challenge)),
          xdr.ScVal.scvVoid(),
          xdr.ScVal.scvVec([]),
        ],
      })
    ),
    auth: [entry],
  });

  const tx = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: env.NETWORK_PASSPHRASE,
  })
    .addOperation(invokeOp)
    .setTimeout(30)
    .build();

  let sim: rpc.Api.SimulateTransactionResponse;
  try {
    sim = await server.simulateTransaction(tx);
  } catch (err) {
    throw new HttpError(
      503,
      `Soroban RPC unavailable: could not verify contract authorization (${err instanceof Error ? err.message : String(err)})`
    );
  }

  if (rpc.Api.isSimulationError(sim) || !rpc.Api.isSimulationSuccess(sim)) {
    throw new HttpError(401, "contract authorization signature verification failed");
  }
}

export function buildSep45Challenge(
  clientContractAddress: string,
  homeDomain: string
): { challenge: Sep45Challenge; payload: string } {
  if (!StrKey.isValidContract(clientContractAddress)) {
    throw new HttpError(400, "clientContractAddress must be a valid C... contract address");
  }

  const now = Math.floor(Date.now() / 1000);
  const unsigned = {
    client_contract: clientContractAddress,
    server_account: serverKeypair.publicKey(),
    home_domain: homeDomain,
    web_auth_domain: env.WEB_AUTH_DOMAIN,
    nonce: Buffer.from(Keypair.random().rawPublicKey()).toString("hex"),
    issued_at: now,
    expires_at: now + 300,
  };

  const server_signature = Buffer.from(
    serverKeypair.sign(challengeSigningPayload(unsigned))
  ).toString("base64");
  const challenge: Sep45Challenge = { ...unsigned, server_signature };

  const payload = JSON.stringify(challenge);
  return { challenge, payload };
}

export async function verifySep45Challenge(
  payloadString: string,
  authEntryXdr: string,
  verifyAuth: ContractAuthVerifier = defaultContractAuthVerifier
): Promise<{ account: string }> {
  let challenge: Sep45Challenge;
  try {
    challenge = JSON.parse(payloadString);
  } catch {
    throw new HttpError(400, "invalid challenge payload json");
  }

  if (!challenge.server_signature || typeof challenge.server_signature !== "string") {
    throw new HttpError(400, "missing server_signature in challenge");
  }

  const validServerSig = serverKeypair.verify(
    challengeSigningPayload(challenge),
    Buffer.from(challenge.server_signature, "base64")
  );
  if (!validServerSig) {
    throw new HttpError(400, "invalid challenge server_signature");
  }

  const now = Math.floor(Date.now() / 1000);
  if (now > challenge.expires_at) {
    throw new HttpError(400, "challenge has expired");
  }

  if (challenge.home_domain !== env.HOME_DOMAIN) {
    throw new HttpError(400, `home_domain must be ${env.HOME_DOMAIN}`);
  }

  if (env.WEB_AUTH_DOMAIN && challenge.web_auth_domain !== env.WEB_AUTH_DOMAIN) {
    throw new HttpError(400, `web_auth_domain must be ${env.WEB_AUTH_DOMAIN}`);
  }

  if (challenge.server_account !== serverKeypair.publicKey()) {
    throw new HttpError(400, "challenge server_account mismatch");
  }

  if (!StrKey.isValidContract(challenge.client_contract)) {
    throw new HttpError(400, "invalid contract address");
  }

  let entry: xdr.SorobanAuthorizationEntry;
  try {
    entry = xdr.SorobanAuthorizationEntry.fromXDR(authEntryXdr, "base64");
  } catch {
    throw new HttpError(400, "invalid authorization_entry_xdr");
  }

  const credentials = typeof (entry as unknown as { credentials?: () => unknown }).credentials === "function"
    ? (entry as unknown as { credentials: () => unknown }).credentials()
    : entry.credentials;

  if (getCredentialsSwitch(credentials) !== "sorobanCredentialsAddress") {
    throw new HttpError(400, "authorization entry credentials must be address credentials");
  }

  const addrCreds = getAddressCredentials(credentials);
  const scAddr = getScAddress(addrCreds);
  if (!scAddr) {
    throw new HttpError(400, "authorization entry credentials missing address");
  }

  const signingAddress = Address.fromScAddress(scAddr).toString();
  if (signingAddress !== challenge.client_contract) {
    throw new HttpError(403, `authorization entry is for ${signingAddress}, expected ${challenge.client_contract}`);
  }

  await verifyAuth(entry, challenge);

  return { account: challenge.client_contract };
}

export function issueContractJwt(contractAddress: string): string {
  return jwt.sign({ sub: contractAddress }, env.JWT_SECRET, {
    algorithm: "HS256",
    issuer: webAuthEndpoint,
    expiresIn: "1h",
  });
}

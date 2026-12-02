import assert from "node:assert/strict";
import test from "node:test";
import { Keypair, StrKey, xdr, Address } from "@stellar/stellar-sdk";

// Mock env before importing sep45
const keeper = Keypair.random();
const server = Keypair.random();
const passphrase = "Test SDF Network ; September 2015";
const homeDomain = "localhost";
const webAuthDomain = "localhost:3001";
const jwtSecret = "a".repeat(32);

Object.assign(process.env, {
  SOROBAN_RPC_URL: "https://soroban-testnet.stellar.org",
  NETWORK_PASSPHRASE: passphrase,
  ESCROW_GATE_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  ZK_VERIFIER_REGISTRY_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  BOND_ASSET_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32)),
  DATABASE_URL: "postgres://unused:unused@127.0.0.1:1/unused",
  KEEPER_SECRET_KEY: keeper.secret(),
  SEP10_SIGNING_SECRET: server.secret(),
  JWT_SECRET: jwtSecret,
  WEB_AUTH_DOMAIN: webAuthDomain,
  HOME_DOMAIN: homeDomain,
});

const { buildSep45Challenge, verifySep45Challenge, issueContractJwt } = await import("./sep45.js");
const { verifyJwt } = await import("./sep10.js");
const { HttpError } = await import("../http-error.js");

const dummyContractAddress = StrKey.encodeContract(Buffer.alloc(32));

function makeAuthEntry(contractAddr: string): string {
  const credentials = xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({
      address: Address.fromString(contractAddr).toScAddress(),
      nonce: 0n,
      signatureExpirationLedger: 1000000,
      signature: xdr.ScVal.scvVoid(),
    })
  );

  const rootInvocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(contractAddr).toScAddress(),
        functionName: "__check_auth",
        args: [],
      })
    ),
    subInvocations: [],
  });

  const entry = new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation,
  });

  return entry.toXDR("base64");
}

test("SEP-45 - builds a signed challenge with client contract and valid expiration", () => {
  const { challenge, payload } = buildSep45Challenge(dummyContractAddress, homeDomain);
  assert.equal(challenge.client_contract, dummyContractAddress);
  assert.equal(challenge.home_domain, homeDomain);
  assert.ok(challenge.expires_at > challenge.issued_at);
  assert.ok(typeof challenge.server_signature === "string" && challenge.server_signature.length > 0);
  assert.ok(typeof payload === "string");
});

test("SEP-45 - rejects non-contract addresses on challenge creation", () => {
  const gAccount = Keypair.random().publicKey();
  assert.throws(() => buildSep45Challenge(gAccount, homeDomain), {
    message: /valid C\.\.\. contract address/,
  });
});

test("SEP-45 - verifies valid authorization entry and issues HS256 JWT with iss", async () => {
  const { payload } = buildSep45Challenge(dummyContractAddress, homeDomain);
  const authXdr = makeAuthEntry(dummyContractAddress);

  const verified = await verifySep45Challenge(payload, authXdr, async () => {});
  assert.equal(verified.account, dummyContractAddress);

  const token = issueContractJwt(verified.account);
  const decoded = verifyJwt(token);
  assert.equal(decoded.sub, dummyContractAddress);
});

test("SEP-45 - rejects bad contract signature when __check_auth verification fails", async () => {
  const { payload } = buildSep45Challenge(dummyContractAddress, homeDomain);
  const authXdr = makeAuthEntry(dummyContractAddress);

  await assert.rejects(
    () =>
      verifySep45Challenge(payload, authXdr, async () => {
        throw new HttpError(401, "contract authorization signature verification failed");
      }),
    { message: /signature verification failed/ }
  );
});

test("SEP-45 - rejects challenge with wrong home_domain", async () => {
  const { payload } = buildSep45Challenge(dummyContractAddress, "evil.example");
  const authXdr = makeAuthEntry(dummyContractAddress);

  await assert.rejects(() => verifySep45Challenge(payload, authXdr, async () => {}), {
    message: /home_domain must be/,
  });
});

test("SEP-45 - rejects expired challenge", async () => {
  const { challenge } = buildSep45Challenge(dummyContractAddress, homeDomain);
  const expiredChallenge = { ...challenge, expires_at: Math.floor(Date.now() / 1000) - 10 };
  const authXdr = makeAuthEntry(dummyContractAddress);

  await assert.rejects(
    () => verifySep45Challenge(JSON.stringify(expiredChallenge), authXdr, async () => {}),
    { message: /invalid challenge server_signature/ }
  );
});

test("SEP-45 - rejects authorization entry with mismatched contract address", async () => {
  const { payload } = buildSep45Challenge(dummyContractAddress, homeDomain);
  const otherBuf = Buffer.alloc(32);
  otherBuf[31] = 1;
  const otherContract = StrKey.encodeContract(otherBuf);
  const authXdr = makeAuthEntry(otherContract);

  await assert.rejects(() => verifySep45Challenge(payload, authXdr, async () => {}), {
    message: /authorization entry is for/,
  });
});

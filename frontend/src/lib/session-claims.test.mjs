import assert from "node:assert/strict";
import test from "node:test";
import { readSessionClaims } from "./session-claims.ts";

const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = (payload) => `${part({ alg: "HS256" })}.${part(payload)}.signature`;
const signedOut = { account: null, expires_at: null, expires_in_ms: null };

test("a live token gives its account, its expiry and the time left", () => {
  assert.deepEqual(readSessionClaims(token({ sub: "GABC", exp: 100 }), 40_000), {
    account: "GABC",
    expires_at: 100_000,
    expires_in_ms: 60_000,
  });
});

test("a token is signed out from the moment of exp", () => {
  assert.deepEqual(readSessionClaims(token({ sub: "GABC", exp: 100 }), 100_000), signedOut);
});

test("a token without exp has no expiry", () => {
  assert.deepEqual(readSessionClaims(token({ sub: "GABC" }), 0), {
    account: "GABC",
    expires_at: null,
    expires_in_ms: null,
  });
});

test("a missing or unreadable token is signed out", () => {
  for (const bad of [undefined, "", "nonsense", "a.b.c", token({ exp: 100 }), token(null)]) {
    assert.deepEqual(readSessionClaims(bad, 0), signedOut, String(bad));
  }
});

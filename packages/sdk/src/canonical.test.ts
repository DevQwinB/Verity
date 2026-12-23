import test from "node:test";
import assert from "node:assert/strict";
import { canonicalJson, canonicalHash } from "./canonical.js";
// The backend's own table, imported so the two copies cannot drift.
import { GOLDEN_HASHES, GOLDEN_VECTORS } from "../../../backend/src/chain/canonical.vectors.js";

test("canonicalJson matches backend golden vectors", () => {
  for (const { name, input, expected } of GOLDEN_VECTORS) {
    const actual = canonicalJson(input);
    assert.equal(actual, expected, `Failed on vector: ${name}`);
  }
});

test("canonicalHash matches the backend's golden digests", () => {
  for (const { input, sha256 } of GOLDEN_HASHES) {
    assert.equal(canonicalHash(input), sha256);
  }
});

test("canonicalJson rejects BigInt serialization with TypeError", () => {
  assert.throws(() => canonicalJson(1n), TypeError);
  assert.throws(() => canonicalJson({ a: 1n }), TypeError);
});

test("canonicalJson produces key-order independent output", () => {
  const obj1 = { a: 1, b: 2, c: 3 };
  const obj2 = { c: 3, a: 1, b: 2 };
  const obj3 = { b: 2, c: 3, a: 1 };
  const expected = '{"a":1,"b":2,"c":3}';

  assert.equal(canonicalJson(obj1), expected);
  assert.equal(canonicalJson(obj2), expected);
  assert.equal(canonicalJson(obj3), expected);
});

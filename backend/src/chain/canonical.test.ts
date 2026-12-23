import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "./canonical.js";
import { GOLDEN_HASHES, GOLDEN_VECTORS } from "./canonical.vectors.js";

test("canonicalJson matches golden vectors", () => {
  for (const { name, input, expected } of GOLDEN_VECTORS) {
    const actual = canonicalJson(input);
    assert.equal(actual, expected, `Failed on vector: ${name}`);
  }
});

test("canonicalJson hashes match expected SHA-256 digests", () => {
  for (const { input, sha256 } of GOLDEN_HASHES) {
    assert.equal(createHash("sha256").update(canonicalJson(input)).digest("hex"), sha256);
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

test("canonicalJson recursively sorts nested objects and objects inside arrays", () => {
  const input = {
    z: [{ b: 2, a: 1 }],
    a: { y: 2, x: 1 },
  };
  const expected = '{"a":{"x":1,"y":2},"z":[{"a":1,"b":2}]}';
  assert.equal(canonicalJson(input), expected);
});

test("canonicalJson contains no whitespace outside of string literals", () => {
  const input = { key: "value with spaces\n\tand newlines", nested: [1, 2, 3] };
  const output = canonicalJson(input);
  // Remove string literal contents and check for any remaining whitespace
  const withoutStrings = output.replace(/"(?:[^"\\]|\\.)*"/g, "");
  assert.equal(/\s/.test(withoutStrings), false);
});

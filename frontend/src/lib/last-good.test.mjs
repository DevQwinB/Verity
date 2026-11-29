import assert from "node:assert/strict";
import test from "node:test";
import { createLastGood } from "./last-good.ts";

test("a copy is served until it reaches the age limit", () => {
  let clock = 0;
  const copies = createLastGood(60_000, 4, () => clock);
  copies.keep("a", 1);
  clock = 59_999;
  assert.equal(copies.get("a"), 1);
  clock = 60_000;
  assert.equal(copies.get("a"), undefined);
});

test("keeping a key again restarts its age", () => {
  let clock = 0;
  const copies = createLastGood(60_000, 4, () => clock);
  copies.keep("a", 1);
  clock = 3_600_000;
  copies.keep("a", 2);
  clock += 5_000;
  assert.equal(copies.get("a"), 2);
});

test("the store never holds more than its limit", () => {
  const copies = createLastGood(60_000, 2, () => 0);
  copies.keep("a", 1);
  copies.keep("b", 2);
  copies.keep("a", 3);
  copies.keep("c", 4);
  assert.equal(copies.get("b"), undefined);
  assert.equal(copies.get("a"), 3);
  assert.equal(copies.get("c"), 4);
});

import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { createArtifactCache, previewArtifact, ARTIFACT_PREVIEW_CHARS } from "./artifact-cache.ts";

const hashOf = (text) => createHash("sha256").update(text).digest("hex");

/** A backend holding `stored`, counting what it is asked for. */
function backend(stored) {
  const requests = [];
  const fetchBase64 = async (hash) => {
    requests.push(hash);
    return hash in stored ? Buffer.from(stored[hash]).toString("base64") : null;
  };
  return { requests, fetchBase64 };
}

test("a hash is requested once, however many callers ask for it", async () => {
  const hash = hashOf("one");
  const { requests, fetchBase64 } = backend({ [hash]: "one" });
  const load = createArtifactCache(fetchBase64);

  const [a, b] = await Promise.all([load(hash), load(hash)]);
  const c = await load(hash);

  assert.deepEqual([a, b, c].map(String), ["one", "one", "one"]);
  assert.equal(requests.length, 1);
});

test("content that does not match its hash is refused and never kept", async () => {
  const hash = hashOf("expected");
  const stored = { [hash]: "tampered" };
  const { requests, fetchBase64 } = backend(stored);
  const load = createArtifactCache(fetchBase64);

  await assert.rejects(load(hash), /hash mismatch/);
  await assert.rejects(load(hash), /hash mismatch/);
  assert.equal(requests.length, 2);

  stored[hash] = "expected";
  assert.equal(String(await load(hash)), "expected");
});

test("a missing artifact or a failed read is asked for again", async () => {
  const hash = hashOf("later");
  const stored = {};
  const { fetchBase64 } = backend(stored);
  let fail = true;
  const load = createArtifactCache(async (h) => {
    if (fail) throw new Error("backend down");
    return fetchBase64(h);
  });

  await assert.rejects(load(hash), /backend down/);
  fail = false;
  assert.equal(await load(hash), null);
  stored[hash] = "later";
  assert.equal(String(await load(hash)), "later");
});

test("the cache is bounded by bytes and drops the least recently used", async () => {
  const texts = ["aaaa", "bbbb", "cccc"];
  const [a, b, c] = texts.map(hashOf);
  const { requests, fetchBase64 } = backend(Object.fromEntries(texts.map((t) => [hashOf(t), t])));
  const load = createArtifactCache(fetchBase64, { maxBytes: 8 });

  await load(a);
  await load(b);
  await load(a);
  await load(c); // over 8 bytes: b is the oldest use
  requests.length = 0;
  await load(a);
  await load(c);
  assert.deepEqual(requests, []);
  await load(b);
  assert.deepEqual(requests, [b]);
});

test("the cache is bounded by count, and an artifact over the byte cap is not kept", async () => {
  const texts = ["a", "b", "far too long to keep"];
  const [a, b, big] = texts.map(hashOf);
  const { requests, fetchBase64 } = backend(Object.fromEntries(texts.map((t) => [hashOf(t), t])));
  const load = createArtifactCache(fetchBase64, { maxBytes: 8, maxEntries: 1 });

  await load(a);
  await load(big);
  await load(big);
  await load(a);
  assert.deepEqual(requests, [a, big, big]);
  await load(b);
  await load(a);
  assert.deepEqual(requests, [a, big, big, b, a]);
});

test("only an artifact over the preview limit is shortened", () => {
  const exact = previewArtifact(Buffer.from("x".repeat(ARTIFACT_PREVIEW_CHARS)));
  assert.equal(exact.truncated, false);
  const long = previewArtifact(Buffer.from("x".repeat(ARTIFACT_PREVIEW_CHARS) + "tail"));
  assert.equal(long.truncated, true);
  assert.equal(long.preview.length, ARTIFACT_PREVIEW_CHARS);
  assert.equal(long.bytes, ARTIFACT_PREVIEW_CHARS + 4);
});

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import {
  evaluateResponse,
  getPinned,
  parseRetryAfter,
  resolvePublicTarget,
  RetrievalTransientError,
} from "./retrieval.js";

describe("parseRetryAfter", () => {
  it("parses numeric seconds into milliseconds", () => {
    assert.equal(parseRetryAfter("30"), 30_000);
    assert.equal(parseRetryAfter("0"), 0);
    assert.equal(parseRetryAfter("120"), 120_000);
  });

  it("parses HTTP date string into future milliseconds", () => {
    const future = new Date(Date.now() + 15_000).toUTCString();
    const parsed = parseRetryAfter(future);
    assert(parsed !== undefined && parsed > 0 && parsed <= 16_000);
  });

  it("returns undefined for undefined, empty or invalid strings", () => {
    assert.equal(parseRetryAfter(undefined), undefined);
    assert.equal(parseRetryAfter(""), undefined);
    assert.equal(parseRetryAfter("invalid-date-or-num"), undefined);
  });
});

describe("RetrievalTransientError with retryAfterMs", () => {
  it("stores and surfaces retryAfterMs", () => {
    const err = new RetrievalTransientError("rate limited", 30_000);
    assert.equal(err.message, "rate limited");
    assert.equal(err.retryAfterMs, 30_000);
  });
});

describe("Retry-After on a real response", () => {
  const retryAfterOf = async (status: number) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(status, { "retry-after": "30" });
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${port}/`;
      const res = await getPinned(await resolvePublicTarget(url, { allowPrivate: true }));
      let thrown: unknown;
      try {
        evaluateResponse({ url }, res);
      } catch (err) {
        thrown = err;
      }
      assert(thrown instanceof RetrievalTransientError);
      return thrown.retryAfterMs;
    } finally {
      server.closeAllConnections();
      server.close();
    }
  };

  it("is carried on the error for 429 and 503", async () => {
    assert.equal(await retryAfterOf(429), 30_000);
    assert.equal(await retryAfterOf(503), 30_000);
  });

  it("is ignored for other inconclusive statuses", async () => {
    assert.equal(await retryAfterOf(500), undefined);
  });

  it("does not read a bare decimal as a date", () => {
    assert.equal(parseRetryAfter("1.5"), undefined);
  });
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { ReplayInfrastructureError } from "./sandbox/runner.js";
import { evaluateResponse } from "./sandbox/retrieval.js";
import { createWorker, type Assignment, type SubmissionLike, type WorkerOptions } from "./worker.js";

const PUBLIC_KEY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const POLL_MS = 3000;
const START_MS = 1_050_000;

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest();
const SPEC = Buffer.from(JSON.stringify({ url: "https://example.com/api" }));
const SPEC_REF = sha256(SPEC).toString("hex");

interface Fake {
  /** submitted_at and challenge window, in seconds. */
  submittedAt?: number;
  windowS?: number;
  challengeOpenedAt?: number;
  finalized?: boolean;
  retrieval?: boolean;
}

/** A worker over any number of fake submissions, a fake clock and no jitter. */
function harness(fakes: Record<string, Fake>, options: Partial<WorkerOptions> = {}) {
  const state = {
    nowMs: START_MS,
    listed: Object.keys(fakes),
    rpcDown: false,
    reads: [] as Array<{ id: string; atMs: number }>,
    votes: [] as Array<{ id: string; atMs: number; matched: boolean }>,
    replays: [] as string[],
  };
  let current = "";

  const worker = createWorker({
    publicKey: PUBLIC_KEY,
    initialReexecutorId: "rex-1",
    pollIntervalMs: POLL_MS,
    random: () => 1,
    retrievalRetryBudgetS: 120,
    connectivityCheckUrl: "https://control.example",
    internetCheckUrl: "https://internet.example",
    now: () => state.nowMs,
    log: { log: () => {}, warn: () => {}, error: () => {} },
    hasConnectivity: async () => ({ reachable: true, public: true }),
    runDeterministicFunction: async () => ({ outputHash: "b".repeat(64), engine: "fake" }),
    client: {
      get_submission: async ({ id }) => {
        current = String(id);
        state.reads.push({ id: current, atMs: state.nowMs });
        if (state.rpcDown) throw new Error("rpc: 503");
        const fake = fakes[current];
        const record: SubmissionLike = {
          finalized: fake.finalized ?? false,
          task_type: { tag: fake.retrieval ? "Retrieval" : "Deterministic", values: undefined },
          claimed_output_hash: Buffer.alloc(32, 1),
          input_hash: sha256(SPEC),
          challenge_window_s: BigInt(fake.windowS ?? 3600),
          submitted_at: BigInt(fake.submittedAt ?? 1000),
        };
        return { result: record };
      },
      get_challenge: async ({ id }) => {
        const openedAt = fakes[String(id)].challengeOpenedAt;
        return { result: openedAt === undefined ? undefined : { opened_at: BigInt(openedAt) } };
      },
      attest_replay: async ({ submission_id, matched }) => {
        state.votes.push({ id: String(submission_id), atMs: state.nowMs, matched });
        return { signAndSend: async () => ({ result: { unwrap: () => {} } }) };
      },
    },
    api: async <T>(path: string): Promise<T> => {
      if (path.endsWith("/assignments")) {
        const assignments: Assignment[] = state.listed.map((id) => ({
          chain_submission_id: id,
          input_ref: SPEC_REF,
          function_ref: SPEC_REF,
        }));
        return { replay_assignments: assignments, spot_check_assignments: [] } as T;
      }
      return { content_base64: SPEC.toString("base64") } as T;
    },
    ...options,
  });

  /** Polls every POLL_MS of fake time, as the real loop does. */
  const pollFor = async (ms: number) => {
    for (const end = state.nowMs + ms; state.nowMs <= end; state.nowMs += POLL_MS) await worker.pollOnce();
  };
  return { worker, state, pollFor };
}

const gaps = (times: number[]) => times.slice(1).map((t, i) => (t - times[i]) / 1000);

describe("per-submission backoff", () => {
  it("honours Retry-After: 30 and still votes no earlier than giveUpAt", async () => {
    const requests: number[] = [];
    const h = harness(
      { "1": { retrieval: true } },
      {
        runRetrieval: async (spec) => {
          requests.push(h.state.nowMs);
          return evaluateResponse(spec, { status: 429, body: "", retryAfter: "30" });
        },
      }
    );
    await h.pollFor(150_000);

    // First failure at t=1050 s, so giveUpAt = 1170 s.
    assert.deepEqual(requests, [START_MS, 1_080_000, 1_110_000, 1_140_000, 1_170_000]);
    assert.deepEqual(h.state.votes, [{ id: "1", atMs: 1_170_000, matched: false }]);
  });

  it("never lets a long Retry-After push the last attempt past giveUpAt", async () => {
    const requests: number[] = [];
    const h = harness(
      { "1": { retrieval: true } },
      {
        runRetrieval: async (spec) => {
          requests.push(h.state.nowMs);
          return evaluateResponse(spec, { status: 429, body: "", retryAfter: "86400" });
        },
      }
    );
    await h.pollFor(150_000);
    assert.deepEqual(requests, [START_MS, 1_170_000]);
    assert.equal(h.state.votes[0].atMs, 1_170_000);
  });

  it("retries a ReplayInfrastructureError with growing gaps, not on every poll", async () => {
    const attempts: number[] = [];
    const h = harness(
      { "1": {} },
      {
        runDeterministicFunction: async () => {
          attempts.push(h.state.nowMs);
          throw new ReplayInfrastructureError("kill switch");
        },
      }
    );
    await h.pollFor(300_000);
    assert.deepEqual(gaps(attempts), [6, 12, 24, 48, 60, 60, 60]);
    assert.equal(h.state.votes.length, 0);
  });

  it("backs off after an RPC error from get_submission", async () => {
    const h = harness({ "1": {} });
    h.state.rpcDown = true;
    await h.pollFor(100_000);
    assert.deepEqual(gaps(h.state.reads.map((r) => r.atMs)), [6, 12, 24, 48]);

    h.state.rpcDown = false;
    await h.pollFor(60_000);
    assert.equal(h.state.votes.length, 1);
  });

  it("does not back off past the time left to vote", async () => {
    const attempts: number[] = [];
    // The window closes at 1000 + 100 = 1100 s, 50 s from now.
    const h = harness(
      { "1": { windowS: 100 } },
      {
        runDeterministicFunction: async () => {
          attempts.push(h.state.nowMs);
          throw new ReplayInfrastructureError("kill switch");
        },
      }
    );
    await h.pollFor(45_000);
    assert.ok(attempts.length >= 5, `only ${attempts.length} attempts before the window closed`);
  });

  it("drops the retry state once the backend stops listing the assignment", async () => {
    const h = harness({ "1": {} });
    h.state.rpcDown = true;
    await h.worker.pollOnce();
    await h.worker.pollOnce();
    assert.equal(h.state.reads.length, 1, "still backing off");

    h.state.listed = [];
    await h.worker.pollOnce();
    h.state.listed = ["1"];
    await h.worker.pollOnce();
    assert.equal(h.state.reads.length, 2, "listed again, so due at once");
  });

  it("reads the submission again on a retry, so a finalized one is not voted on", async () => {
    const fakes: Record<string, Fake> = { "1": {} };
    let replays = 0;
    const h = harness(fakes, {
      runDeterministicFunction: async () => {
        replays++;
        throw new ReplayInfrastructureError("kill switch");
      },
    });
    await h.worker.pollOnce();
    fakes["1"].finalized = true;
    await h.pollFor(60_000);
    assert.equal(replays, 1);
    assert.equal(h.state.votes.length, 0);
  });
});

describe("deadline order", () => {
  it("works on the earliest deadline first, from the first poll on", async () => {
    const { worker, state } = harness({
      "1": { windowS: 900 },
      "2": { windowS: 200 },
      "3": { windowS: 500 },
    });
    await worker.pollOnce();
    assert.deepEqual(state.votes.map((v) => v.id), ["2", "3", "1"]);
  });

  it("uses the challenge deadline once the window has closed, and puts unvotable ones last", async () => {
    const { worker, state } = harness({
      // Window closed, no challenge: the contract takes no more votes.
      "1": { submittedAt: 100, windowS: 600 },
      // Open window ending at 1600 s.
      "2": { windowS: 600 },
      // Window closed at 700 s, challenged at 600 s: votes count until 1200 s.
      "3": { submittedAt: 100, windowS: 600, challengeOpenedAt: 600 },
    });
    await worker.pollOnce();
    assert.deepEqual(state.votes.map((v) => v.id), ["3", "2", "1"]);
  });
});

describe("replayConcurrency", () => {
  const stalls = () => {
    let release!: () => void;
    const stalled = new Promise<void>((resolve) => (release = resolve));
    return { stalled, release };
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it("lets another assignment finish while one stalls, and sends votes one at a time", async () => {
    const { stalled, release } = stalls();
    let sending = 0;
    let mostAtOnce = 0;
    let replays = 0;
    const voted: bigint[] = [];
    const { worker } = harness(
      { "1": { windowS: 200 }, "2": { windowS: 300 }, "3": { windowS: 400 } },
      {
        replayConcurrency: 2,
        runDeterministicFunction: async () => {
          if (replays++ === 0) await stalled;
          return { outputHash: "b".repeat(64), engine: "fake" };
        },
        client: {
          get_submission: async () => ({
            result: {
              finalized: false,
              task_type: { tag: "Deterministic", values: undefined },
              claimed_output_hash: Buffer.alloc(32, 1),
              input_hash: sha256(SPEC),
              challenge_window_s: 3600n,
              submitted_at: 1000n,
            },
          }),
          attest_replay: async ({ submission_id }) => ({
            signAndSend: async () => {
              mostAtOnce = Math.max(mostAtOnce, ++sending);
              await settle();
              sending--;
              voted.push(submission_id);
              return {};
            },
          }),
        },
      }
    );
    const poll = worker.pollOnce();
    while (voted.length < 2) await settle();
    assert.deepEqual(voted, [2n, 3n]);
    release();
    await poll;
    assert.deepEqual(voted, [2n, 3n, 1n]);
    assert.equal(mostAtOnce, 1);
  });
});

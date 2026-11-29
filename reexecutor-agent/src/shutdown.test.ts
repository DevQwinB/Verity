import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
import { DUPLICATE_SIGNAL_MS, handleStopSignals, runUntilStopped } from "./shutdown.js";
import { startWorker } from "./worker-process.fixture.js";
import { createWorker, type EscrowGateLike } from "./worker.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const noErrors = (err: unknown) => assert.fail(String(err));

describe("runUntilStopped", () => {
  it("lets the poll in progress finish, then stops polling", async () => {
    const stopping = new AbortController();
    let polls = 0;
    let finished = false;
    const run = runUntilStopped({
      pollOnce: async () => {
        polls++;
        await sleep(200);
        finished = true;
      },
      pollMs: 5,
      stopping: stopping.signal,
      onPollError: noErrors,
    });
    await sleep(50);
    stopping.abort();
    assert.equal(await run, true);
    assert.equal(finished, true);
    assert.equal(polls, 1);
  });

  it("gives up on a poll that outlasts the grace period", async () => {
    const stopping = new AbortController();
    let release!: () => void;
    const stuck = runUntilStopped({
      pollOnce: () => new Promise<void>((resolve) => (release = resolve)),
      pollMs: 5,
      stopping: stopping.signal,
      graceMs: 50,
      onPollError: noErrors,
    });
    stopping.abort();
    assert.equal(await stuck, false);
    release();
  });

  it("starts nothing when already stopping", async () => {
    const run = runUntilStopped({
      pollOnce: async () => assert.fail("polled"),
      pollMs: 5,
      stopping: AbortSignal.abort(),
      onPollError: noErrors,
    });
    assert.equal(await run, true);
  });

  it("does not wait out the pause between polls", { timeout: 2000 }, async () => {
    const stopping = new AbortController();
    const run = runUntilStopped({
      pollOnce: async () => {},
      pollMs: 600_000,
      stopping: stopping.signal,
      onPollError: noErrors,
    });
    await sleep(20);
    stopping.abort();
    assert.equal(await run, true);
  });
});

describe("handleStopSignals", () => {
  it("aborts on the first signal and exits 130 on the second", () => {
    const signals = new EventEmitter();
    const stopping = new AbortController();
    const first: string[] = [];
    const exits: number[] = [];
    let nowMs = 10_000;
    handleStopSignals(stopping, (s) => first.push(s), (code) => exits.push(code), signals, () => nowMs);
    signals.emit("SIGTERM");
    assert.equal(stopping.signal.aborted, true);
    assert.deepEqual([first, exits], [["SIGTERM"], []]);
    // The copy a wrapper such as pnpm forwards right behind the original.
    nowMs += DUPLICATE_SIGNAL_MS - 1;
    signals.emit("SIGTERM");
    assert.deepEqual(exits, []);
    nowMs += 1;
    signals.emit("SIGINT");
    assert.deepEqual([first, exits], [["SIGTERM"], [130]]);
  });
});

describe("createWorker while stopping", () => {
  it("finishes the assignment in progress and starts no other", async () => {
    const stopping = new AbortController();
    const voted: bigint[] = [];
    let release!: () => void;
    const replaying = new Promise<void>((resolve) => (release = resolve));
    let polls = 0;
    const client: EscrowGateLike = {
      get_submission: async () => ({
        result: {
          finalized: false,
          task_type: { tag: "Deterministic", values: undefined },
          claimed_output_hash: Buffer.alloc(32, 1),
          input_hash: Buffer.alloc(32),
          challenge_window_s: 3600n,
          submitted_at: 1000n,
        },
      }),
      attest_replay: async ({ submission_id }) => ({
        signAndSend: async () => {
          voted.push(submission_id);
          return {};
        },
      }),
    };
    const worker = createWorker({
      publicKey: "GAAAAAAA",
      initialReexecutorId: "rex-1",
      stopping: stopping.signal,
      now: () => 1_050_000,
      log: { log: () => {}, warn: () => {}, error: () => {} },
      client,
      reExecute: async () => {
        await replaying;
        return { outputHash: "b".repeat(64), engine: "fake" };
      },
      api: async <T>(): Promise<T> => {
        polls++;
        return {
          replay_assignments: ["1", "2"].map((id) => ({ chain_submission_id: id, input_ref: null, function_ref: null })),
          spot_check_assignments: [],
        } as T;
      },
    });
    const run = runUntilStopped({
      pollOnce: () => worker.pollOnce(),
      pollMs: 5,
      stopping: stopping.signal,
      onPollError: noErrors,
    });
    while (worker.inProgress().length === 0) await sleep(5);
    assert.deepEqual(worker.inProgress(), ["1"]);
    stopping.abort();
    release();
    assert.equal(await run, true);
    assert.deepEqual(voted, [1n]);
    assert.equal(polls, 1);
    assert.deepEqual(worker.inProgress(), []);
  });
});

// Windows has no SIGTERM to deliver to a child process.
describe("the worker process", { skip: process.platform === "win32" }, () => {
  it("exits 0 on SIGINT between polls", { timeout: 90_000 }, async () => {
    const worker = await startWorker([], 0);
    try {
      await worker.until(() => worker.counts.polls >= 2, "second poll");
      worker.proc.kill("SIGINT");
      assert.equal(await worker.exited, 0, worker.output());
      assert.match(worker.output(), /SIGINT received, stopping/);
      assert.match(worker.output(), /\[reexecutor-agent\] stopped/);
    } finally {
      worker.cleanUp();
    }
  });

  it("on SIGTERM mid-assignment, confirms the vote, polls no more and exits 0", { timeout: 90_000 }, async () => {
    const worker = await startWorker(["7"], 1500);
    try {
      await worker.until(() => worker.output().includes("stub: vote sent"), "vote in flight");
      const polls = worker.counts.polls;
      worker.proc.kill("SIGTERM");
      assert.equal(await worker.exited, 0, worker.output());
      assert.match(worker.output(), /waiting up to 25s for submission #7/);
      assert.match(worker.output(), /stub: vote confirmed[\s\S]*attest_replay tx: stub-tx[\s\S]*\[reexecutor-agent\] stopped/);
      assert.equal(worker.counts.polls, polls);
    } finally {
      worker.cleanUp();
    }
  });

  it("exits at once, with 130, on a second signal", { timeout: 90_000 }, async () => {
    const worker = await startWorker(["7"], 600_000);
    try {
      await worker.until(() => worker.output().includes("stub: vote sent"), "vote in flight");
      worker.proc.kill("SIGTERM");
      await worker.until(() => worker.output().includes("SIGTERM received"), "first signal");
      await sleep(DUPLICATE_SIGNAL_MS + 100);
      worker.proc.kill("SIGTERM");
      assert.equal(await worker.exited, 130, worker.output());
      assert.doesNotMatch(worker.output(), /vote confirmed/);
    } finally {
      worker.cleanUp();
    }
  });
});

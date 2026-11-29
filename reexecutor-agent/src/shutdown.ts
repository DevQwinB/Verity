/**
 * Stopping the worker: the poll loop, the grace period for the work in
 * progress and the signal handlers. See "Stopping the worker" in the README.
 */
import { setTimeout as sleep } from "node:timers/promises";

/** How long a stop waits for the assignment in progress. Keep below
 * `stop_grace_period` in docker-compose.yml, or Docker kills the process first. */
export const SHUTDOWN_GRACE_MS = 25_000;

/** Waits for `work`, giving up `graceMs` after `stopping` aborts. Resolves
 * false when it gave up while `work` was still running. */
function withinGrace(work: Promise<void>, stopping: AbortSignal, graceMs: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      timer = setTimeout(() => resolve(false), graceMs);
    };
    const disarm = () => {
      clearTimeout(timer);
      stopping.removeEventListener("abort", arm);
    };
    if (stopping.aborted) arm();
    else stopping.addEventListener("abort", arm, { once: true });
    work.then(
      () => {
        disarm();
        resolve(true);
      },
      (err) => {
        disarm();
        reject(err);
      }
    );
  });
}

export interface RunOptions {
  pollOnce: () => Promise<void>;
  pollMs: number;
  stopping: AbortSignal;
  /** Poll a single time (`--once`). */
  once?: boolean;
  graceMs?: number;
  /** Called with a failed poll; throwing from it ends the loop. */
  onPollError: (err: unknown) => void;
}

/** Polls until `stopping` aborts. The pause between polls ends at once; a poll
 * in progress gets `graceMs` to finish. Resolves false when it did not. */
export async function runUntilStopped(options: RunOptions): Promise<boolean> {
  const { pollOnce, pollMs, stopping, once = false, graceMs = SHUTDOWN_GRACE_MS, onPollError } = options;
  while (!stopping.aborted) {
    if (!(await withinGrace(pollOnce().catch(onPollError), stopping, graceMs))) return false;
    if (once || stopping.aborted) break;
    // Rejects only when `stopping` aborts, which the loop condition handles.
    await sleep(pollMs, undefined, { signal: stopping }).catch(() => {});
  }
  return true;
}

/** A repeat this soon after the first signal is the same request arriving twice:
 * Ctrl-C reaches the whole process group, and `pnpm start` then forwards it to
 * its child as well. Taking that for a second Ctrl-C would abandon the vote in
 * progress. */
export const DUPLICATE_SIGNAL_MS = 500;

/** The first SIGTERM or SIGINT aborts `stopping`; a second exits at once. */
export function handleStopSignals(
  stopping: AbortController,
  onFirst: (signal: string) => void,
  exit: (code: number) => void = process.exit,
  signals: { on: (signal: "SIGTERM" | "SIGINT", listener: () => void) => unknown } = process,
  now: () => number = Date.now
): void {
  let firstAt = 0;
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    signals.on(signal, () => {
      if (stopping.signal.aborted) {
        if (now() - firstAt < DUPLICATE_SIGNAL_MS) return;
        console.log(`[reexecutor-agent] second signal (${signal}), exiting now`);
        exit(130);
        return;
      }
      firstAt = now();
      stopping.abort();
      onFirst(signal);
    });
  }
}

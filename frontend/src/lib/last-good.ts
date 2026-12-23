import type { GateConfig, SubmissionDetail } from "./types";

/** Short-lived, bounded copies of the last successful backend reads, used only
 * to keep a submission page on screen when a background refresh fails.
 *
 * Every refresh renders the page's reads again, and a render that throws is
 * replaced by app/error.tsx. A copy is returned only to a read that has just
 * failed, so a backend that answers is never held back by it. */
export interface LastGood<T> {
  keep(key: string, value: T): void;
  /** The copy kept for `key`, unless it is older than the age limit. */
  get(key: string): T | undefined;
}

export function createLastGood<T>(
  maxAgeMs: number,
  maxEntries: number,
  now: () => number = Date.now
): LastGood<T> {
  const entries = new Map<string, { at: number; value: T }>();
  return {
    keep(key, value) {
      entries.delete(key);
      entries.set(key, { at: now(), value });
      // Oldest first, so eviction stops at the first copy still worth keeping.
      for (const [oldest, kept] of entries) {
        if (entries.size <= maxEntries && now() - kept.at < maxAgeMs) break;
        entries.delete(oldest);
      }
    },
    get(key) {
      const kept = entries.get(key);
      return kept && now() - kept.at < maxAgeMs ? kept.value : undefined;
    },
  };
}

// On globalThis because the page and the status route are bundled separately
// and must see the same copies.
const shared = globalThis as typeof globalThis & {
  verityLastGood?: {
    submissions: LastGood<SubmissionDetail>;
    config: LastGood<GateConfig>;
  };
};

export const lastGood = (shared.verityLastGood ??= {
  // Refreshed by every successful status poll, so an open page's copy is
  // seconds old when a refresh needs it.
  submissions: createLastGood<SubmissionDetail>(60_000, 64),
  // The polls do not read the deployment's rules, and those change only by an
  // admin transaction, so their copy is kept for longer.
  config: createLastGood<GateConfig>(60 * 60_000, 1),
});

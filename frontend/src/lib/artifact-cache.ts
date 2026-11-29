import { createHash } from "node:crypto";

/** How much of an artifact a page shows before linking to the whole of it. */
export const ARTIFACT_PREVIEW_CHARS = 4096;

export const ARTIFACT_HASH = /^[0-9a-f]{64}$/;

/**
 * A bounded, least-recently-used cache of artifacts. An artifact is stored
 * under its own sha256, so a copy that matches its hash never goes stale.
 *
 * Only content that matches is kept. A missing artifact or a failed read is
 * not remembered, so the next call asks again. Content that does not match its
 * hash throws, and is never returned.
 */
export function createArtifactCache(
  fetchBase64: (hash: string) => Promise<string | null>,
  { maxBytes = 16 * 1024 * 1024, maxEntries = 512 } = {}
): (hash: string) => Promise<Buffer | null> {
  const entries = new Map<string, Buffer>();
  const inFlight = new Map<string, Promise<Buffer | null>>();
  let bytes = 0;

  function remember(hash: string, content: Buffer) {
    if (content.byteLength > maxBytes) return;
    entries.set(hash, content);
    bytes += content.byteLength;
    for (const [oldest, kept] of entries) {
      if (bytes <= maxBytes && entries.size <= maxEntries) break;
      entries.delete(oldest);
      bytes -= kept.byteLength;
    }
  }

  async function read(hash: string): Promise<Buffer | null> {
    const encoded = await fetchBase64(hash);
    if (encoded === null) return null;
    const content = Buffer.from(encoded, "base64");
    const actual = createHash("sha256").update(content).digest("hex");
    if (actual !== hash) throw new Error(`Artifact hash mismatch: expected ${hash}, got ${actual}`);
    remember(hash, content);
    return content;
  }

  return async function load(hash) {
    const kept = entries.get(hash);
    if (kept) {
      entries.delete(hash);
      entries.set(hash, kept);
      return kept;
    }
    // Callers that arrive while a read is running share it.
    let pending = inFlight.get(hash);
    if (!pending) {
      pending = read(hash).finally(() => inFlight.delete(hash));
      inFlight.set(hash, pending);
    }
    return pending;
  };
}

/** The start of an artifact as text, and whether anything was left out. */
export function previewArtifact(content: Buffer, limit = ARTIFACT_PREVIEW_CHARS) {
  const text = content.toString("utf8");
  return { preview: text.slice(0, limit), truncated: text.length > limit, bytes: content.byteLength };
}

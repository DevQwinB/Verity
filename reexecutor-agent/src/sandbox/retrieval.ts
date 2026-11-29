import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import zlib from "node:zlib";
import { Networks } from "@stellar/stellar-sdk";
import { canonicalHash } from "./canonical.js";
import { isPrivateAddress } from "./address.js";
import { NO_OUTPUT_HASH } from "../vote.js";

export { isPrivateAddress };

/**
 * The input artifact of a retrieval task: the request the agent claims to
 * have made. A re-executor re-issues exactly this request and compares the
 * (optionally JSON-pointer-extracted) result with the agent's claimed output.
 */
export interface RetrievalSpec {
  url: string;
  /** RFC 6901 JSON pointer into a JSON response body, e.g. "/data/0/price". */
  pointer?: string;
}

const MAX_BODY_BYTES = 1_000_000;
const TIMEOUT_MS = 10_000;
/** Hard cap on one whole request. TIMEOUT_MS only trips on silence, so a
 * server dripping a byte every few seconds would otherwise hold the worker
 * (and its heartbeat) for as long as it likes. */
const TOTAL_TIMEOUT_MS = 30_000;
/** Sent on every retrieval request. Keep fixed across versions (and in sync with
 * README.md) so target behaviour does not vary by worker version. */
export const RETRIEVAL_USER_AGENT = "Verity-Reexecutor/1 (+https://github.com/DevQwinB/Verity)";

/**
 * The target could not be reached (DNS failure including ENOTFOUND, network error),
 * or answered in a way that says "try again" or is inconclusive (>= 500, 408,
 * 429, 401, 403, 451). That may be the target, or it may be this host's
 * resolver, network or IP range — and a vote is irreversible — so the caller
 * retries for a while and then checks its own connectivity before concluding
 * anything (after the retry budget a still-failing target is voted as a
 * mismatch).
 */
export class RetrievalTransientError extends Error {
  constructor(
    message: string,
    /** How long the target asked to be left alone (Retry-After on 429/503). */
    readonly retryAfterMs?: number
  ) {
    super(message);
  }
}

/** A Retry-After header (delay in seconds, or an HTTP date) as milliseconds
 * from `nowMs`; undefined when absent or unreadable. */
export function parseRetryAfter(header: string | undefined, nowMs = Date.now()): number | undefined {
  const value = header?.trim() ?? "";
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  // Date.parse reads stray numbers such as "1.5" as dates, so require a name.
  const date = /[a-z]/i.test(value) ? Date.parse(value) : NaN;
  return Number.isNaN(date) ? undefined : Math.max(0, date - nowMs);
}

/**
 * This host has no route to any of the target's checked addresses (an
 * IPv6-only target on an IPv4-only host, the Docker default). That says
 * nothing about the target, so the caller must not vote.
 */
export class RetrievalHostError extends Error {}

/** The host cannot reach this address family at all. */
const NO_ROUTE_CODES = new Set(["ENETUNREACH", "EADDRNOTAVAIL"]);
/** No connection was established, so another checked address may still answer. */
const CONNECT_FAILURE_CODES = new Set([...NO_ROUTE_CODES, "ECONNREFUSED", "EHOSTUNREACH", "ETIMEDOUT"]);

export function isNoRouteError(err: unknown): boolean {
  return NO_ROUTE_CODES.has((err as NodeJS.ErrnoException | undefined)?.code ?? "");
}

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

interface PinnedTarget {
  url: URL;
  /** The first checked address. */
  address: string;
  family: 4 | 6;
  /** Every checked address, in the order they are tried. */
  addresses?: PinnedAddress[];
}

/** A retrieval spec is attacker-controlled input: without this, any agent
 * could point re-executors at their operator's internal network (cloud
 * metadata endpoints, localhost admin ports) and read the result back.
 *
 * Returns every checked address, IPv4 first. The request is then made only to
 * those addresses, so the name cannot resolve somewhere else between the check
 * and the connection.
 *
 * allowPrivate skips only the non-public-address refusal, for URLs that come
 * from the operator's own configuration. It defaults to false so a caller
 * that forgets it fails closed. */
export async function resolvePublicTarget(
  raw: string,
  opts: { allowPrivate: boolean } = { allowPrivate: false }
): Promise<PinnedTarget & { addresses: PinnedAddress[] }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`retrieval url is not a valid URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`unsupported retrieval protocol: ${url.protocol}`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: Array<{ address: string; family: number }>;
  if (isIP(host)) {
    addresses = [{ address: host, family: isIP(host) }];
  } else {
    try {
      addresses = await lookup(host, { all: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // The resolver on this host can answer NXDOMAIN wrongly (e.g. captive
      // portal or flaky DNS), and a vote is irreversible: treat failure to resolve
      // as inconclusive rather than an immediate mismatch.
      throw new RetrievalTransientError(`could not resolve ${host}: ${code ?? (err as Error).message}`);
    }
  }
  if (addresses.length === 0) throw new Error(`retrieval host ${host} has no address`);
  if (!opts.allowPrivate && addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error(`retrieval target ${host} resolves to a non-public address`);
  }
  // IPv4 first: plenty of hosts have no IPv6 route.
  const checked: PinnedAddress[] = [
    ...addresses.filter((a) => a.family !== 6),
    ...addresses.filter((a) => a.family === 6),
  ].map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
  return { url, ...checked[0], addresses: checked };
}

/** The connection to one address was never established. */
class ConnectFailure extends Error {
  constructor(
    readonly transient: Error,
    readonly code: string | undefined
  ) {
    super(transient.message);
  }
}

function requestAddress(
  target: PinnedTarget,
  connectTimeoutMs: number,
  totalTimeoutMs: number
): Promise<{ status: number; body: string; retryAfter?: string }> {
  return new Promise((resolve, reject) => {
    const transport = target.url.protocol === "https:" ? https : http;
    const req = transport.get(
      target.url,
      {
        headers: {
          accept: "application/json, text/plain;q=0.9, */*;q=0.1",
          "user-agent": RETRIEVAL_USER_AGENT,
        },
        timeout: TIMEOUT_MS,
        // Never a pooled socket: it may lead to a different address than this one.
        agent: false,
        // Connect to the address that was vetted, whatever DNS says now.
        // Answered on a later turn: a connect that fails at once (ENETUNREACH)
        // would otherwise emit "error" on the socket before the request is
        // listening to it, and crash the process.
        lookup: (_hostname, options, callback) => {
          setImmediate(() => {
            if (typeof options === "object" && options.all) {
              (callback as (err: null, addresses: Array<{ address: string; family: number }>) => void)(null, [
                { address: target.address, family: target.family },
              ]);
            } else {
              (callback as (err: null, address: string, family: number) => void)(null, target.address, target.family);
            }
          });
        },
      },
      (res) => {
        // Only a body that will be read is decoded. Any other status settles the
        // outcome by itself, so an encoding we cannot read there must not turn a
        // retryable 429 or 503 into a mismatch. 204 and 205 have no body.
        const status = res.statusCode ?? 0;
        const hasBody = status >= 200 && status < 300 && status !== 204 && status !== 205;
        const encoding = hasBody ? (res.headers["content-encoding"] ?? "").trim().toLowerCase() : "";

        let stream: NodeJS.ReadableStream = res;
        let decompressor: zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null = null;

        if (encoding && encoding !== "identity") {
          if (encoding === "gzip" || encoding === "x-gzip") {
            decompressor = zlib.createGunzip();
          } else if (encoding === "deflate") {
            decompressor = zlib.createInflate();
          } else if (encoding === "br") {
            decompressor = zlib.createBrotliDecompress();
          } else {
            reject(new Error(`unsupported content-encoding: ${encoding}`));
            res.destroy();
            req.destroy();
            return;
          }

          decompressor.on("error", (err) => {
            reject(new Error(`decompression failed: ${err.message}`));
            res.destroy();
            req.destroy();
          });

          res.on("error", (err) => {
            decompressor?.destroy();
            reject(new RetrievalTransientError(`response interrupted: ${err.message}`));
          });

          res.pipe(decompressor);
          stream = decompressor;
        } else {
          res.on("error", (err) => reject(new RetrievalTransientError(`response interrupted: ${err.message}`)));
        }

        const chunks: Buffer[] = [];
        let size = 0;
        stream.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            reject(new Error("retrieval response too large"));
            if (decompressor) {
              decompressor.destroy();
            }
            res.destroy();
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        stream.on("end", () => {
          const decoder = new TextDecoder("utf-8");
          const body = decoder.decode(Buffer.concat(chunks));
          resolve({ status, body, retryAfter: res.headers["retry-after"] });
        });
      }
    );
    let connected = false;
    let connectTimedOut = false;
    const giveUp = (why: string) => {
      connectTimedOut ||= !connected;
      req.destroy(new RetrievalTransientError(why));
    };
    // Only when it is the tighter limit; otherwise the overall deadline covers it.
    const connectDeadline =
      connectTimeoutMs < totalTimeoutMs ? setTimeout(() => giveUp("connect timed out"), connectTimeoutMs) : undefined;
    req.on("socket", (socket) =>
      socket.once("connect", () => {
        connected = true;
        clearTimeout(connectDeadline);
      })
    );
    req.on("timeout", () => giveUp(`no response within ${TIMEOUT_MS / 1000}s`));
    const deadline = setTimeout(() => giveUp(`not finished within ${totalTimeoutMs / 1000}s`), totalTimeoutMs);
    req.on("close", () => {
      clearTimeout(deadline);
      clearTimeout(connectDeadline);
    });
    req.on("error", (err: NodeJS.ErrnoException) => {
      const transient =
        err instanceof RetrievalTransientError ? err : new RetrievalTransientError(`request failed: ${err.message}`);
      const neverConnected = !connected && (connectTimedOut || CONNECT_FAILURE_CODES.has(err.code ?? ""));
      reject(neverConnected ? new ConnectFailure(transient, err.code) : transient);
    });
  });
}



/** One GET, never following redirects, to the first checked address that
 * accepts a connection. Only a failure to connect moves on to the next one:
 * once connected, whatever happens is final. Resolves with any HTTP response
 * and the address that gave it. Rejects with RetrievalHostError when this host
 * had no route to any address, and with RetrievalTransientError when no
 * response could otherwise be obtained. */
export async function getPinned(
  target: PinnedTarget,
  totalTimeoutMs = TOTAL_TIMEOUT_MS
): Promise<{ status: number; body: string; address: string; retryAfter?: string }> {
  const addresses = target.addresses ?? [{ address: target.address, family: target.family }];
  const end = Date.now() + totalTimeoutMs;
  const failures: ConnectFailure[] = [];
  for (const [i, { address, family }] of addresses.entries()) {
    const remaining = end - Date.now();
    if (remaining <= 0) break;
    // Shared out so that a few silent addresses cannot use up the whole
    // deadline before the others are tried.
    const connectTimeoutMs = Math.min(TIMEOUT_MS, Math.ceil(remaining / (addresses.length - i)));
    try {
      const res = await requestAddress({ url: target.url, address, family }, connectTimeoutMs, remaining);
      return { ...res, address };
    } catch (err) {
      if (!(err instanceof ConnectFailure)) throw err;
      failures.push(err);
    }
  }
  if (failures.length === addresses.length && failures.every(isNoRouteError)) {
    throw new RetrievalHostError(`this host has no route to the target: ${failures.map((f) => f.message).join("; ")}`);
  }
  throw failures.at(-1)?.transient ?? new RetrievalTransientError(`not finished within ${totalTimeoutMs / 1000}s`);
}

const CANONICAL_ARRAY_INDEX = /^(0|[1-9]\d*)$/;

export function resolvePointer(doc: unknown, pointer: string): unknown {
  if (pointer === "") return doc;
  if (!pointer.startsWith("/")) throw new Error(`invalid JSON pointer: ${pointer}`);
  let node: any = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (node === null || typeof node !== "object") {
      throw new Error(`JSON pointer ${pointer} does not resolve in the response`);
    }
    if (Array.isArray(node)) {
      if (!CANONICAL_ARRAY_INDEX.test(key)) {
        throw new Error(`JSON pointer ${pointer} does not resolve in the response`);
      }
      const index = Number(key);
      if (index >= node.length) {
        throw new Error(`JSON pointer ${pointer} does not resolve in the response`);
      }
      node = node[index];
    } else {
      if (!Object.hasOwn(node, key)) {
        throw new Error(`JSON pointer ${pointer} does not resolve in the response`);
      }
      node = node[key];
    }
  }
  return node;
}

/**
 * Returns true if an HTTP status indicates an inconclusive result (e.g. rate limit,
 * transient server error, or client IP-specific restriction like WAF/geo-block:
 * 401, 403, 408, 429, 451, or >= 500).
 */
export function isInconclusiveStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429 || status === 401 || status === 403 || status === 451;
}

/**
 * Re-issues the declared request. Throws a plain Error for an outcome that
 * settles the question against the submission (bad spec, credentials in URL,
 * private target, redirect, definitive 4xx like 404/410, oversize, pointer
 * that does not resolve), and a RetrievalTransientError for one that is
 * inconclusive (unresolvable host, target unreachable, >= 500, 408, 429, 401,
 * 403, 451). Throws RetrievalHostError, which must never become a vote, when
 * this host has no route to any of the target's addresses.
 * After the retry budget a still-failing target is voted as a mismatch.
 */
export async function runRetrieval(spec: RetrievalSpec): Promise<{ outputHash: string; output: unknown; engine: string }> {
  if (!spec || typeof spec.url !== "string") {
    throw new Error('retrieval input artifact must be JSON of the form {"url": "...", "pointer"?: "/..."}');
  }
  let parsed: URL;
  try {
    parsed = new URL(spec.url);
  } catch {
    throw new Error(`retrieval url is not a valid URL: ${spec.url}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("retrieval url must not contain credentials");
  }
  const target = await resolvePublicTarget(spec.url);
  return evaluateResponse(spec, await getPinned(target));
}

/** Judges the response to a retrieval request: the output it yields, or the
 * error runRetrieval documents. */
export function evaluateResponse(
  spec: RetrievalSpec,
  res: { status: number; body: string; retryAfter?: string }
): { outputHash: string; output: unknown; engine: string } {
  // A redirect could bounce to a private address, and a moved resource is a
  // legitimate mismatch anyway: the agent declared this URL, not another.
  if (res.status >= 300 && res.status < 400) throw new Error(`retrieval target redirected (HTTP ${res.status})`);
  if (isInconclusiveStatus(res.status)) {
    const askedToWait = res.status === 429 || res.status === 503;
    throw new RetrievalTransientError(
      `retrieval target answered HTTP ${res.status}`,
      askedToWait ? parseRetryAfter(res.retryAfter) : undefined
    );
  }
  if (res.status < 200 || res.status >= 300) throw new Error(`retrieval target answered HTTP ${res.status}`);

  let body: unknown = res.body;
  try {
    body = JSON.parse(res.body);
  } catch {
    if (spec.pointer) throw new Error("a JSON pointer was given but the response is not JSON");
  }
  const output = spec.pointer !== undefined ? resolvePointer(body, spec.pointer) : body;
  return { outputHash: canonicalHash(output), output, engine: "http-refetch (public egress only, address pinned)" };
}

export interface ConnectivityResult {
  reachable: boolean;
  public: boolean;
}

/** Reports whether this host can reach the endpoint at controlUrl, and whether
 * that endpoint is on the public internet. Used before blaming a target for
 * being unreachable.
 *
 * controlUrl comes from the operator's own configuration (by default their
 * Soroban RPC URL, often on localhost or a private network), not from a
 * submitter, so it may resolve to a private address. If it does, public is
 * false; a private probe that succeeds does not prove internet access on its
 * own. */
export async function hasConnectivity(controlUrl: string): Promise<ConnectivityResult> {
  try {
    const target = await resolvePublicTarget(controlUrl, { allowPrivate: true });
    const { address } = await getPinned(target);
    return { reachable: true, public: !isPrivateAddress(address) };
  } catch {
    return { reachable: false, public: false };
  }
}

/** Returns the default public endpoint to probe for internet access based on the
 * network passphrase. Horizon root is public and returns 200 OK. */
export function defaultInternetCheckUrl(networkPassphrase?: string): string {
  return networkPassphrase === Networks.PUBLIC
    ? "https://horizon.stellar.org"
    : "https://horizon-testnet.stellar.org";
}

/**
 * Asserts that this host has proven outbound connectivity before blaming an unreachable
 * retrieval target.
 *
 * If connectivityUrl is private, this host must also verify public internet access via
 * internetUrl. Throws an error if outbound connectivity or internet access cannot be proven.
 */
export async function assertOutboundConnectivity(
  connectivityUrl: string,
  internetUrl?: string,
  probe: (url: string) => Promise<ConnectivityResult> = hasConnectivity
): Promise<void> {
  const primary = await probe(connectivityUrl);
  if (!primary.reachable) {
    throw new Error("this host has no outbound connectivity; not voting");
  }
  if (!primary.public) {
    const secondary = await probe(internetUrl ?? defaultInternetCheckUrl());
    if (!secondary.reachable || !secondary.public) {
      throw new Error("this host has no public internet access; not voting");
    }
  }
}

export interface DecideRetrievalVoteOptions {
  message: string;
  budget: number;
  connectivityUrl: string;
  internetUrl?: string;
  probe?: (url: string) => Promise<ConnectivityResult>;
}

/**
 * Decides whether to cast a mismatch vote for a target that stayed unreachable.
 *
 * Only casts the mismatch vote if this host proves it has public internet access.
 * If only a private probe succeeds (or no probe succeeds), throws an Error so that
 * the assignment is retried rather than voting against an honest submitter.
 */
export async function decideRetrievalTargetUnreachable(
  opts: DecideRetrievalVoteOptions
): Promise<{ outputHash: string; engine: string }> {
  const probe = opts.probe ?? hasConnectivity;
  try {
    await assertOutboundConnectivity(opts.connectivityUrl, opts.internetUrl, probe);
  } catch (err) {
    throw new Error(`retrieval inconclusive (${opts.message}) and ${(err as Error).message}`);
  }
  return {
    outputHash: NO_OUTPUT_HASH,
    engine: `retrieval failed: target unreachable for ${Math.round(opts.budget)}s while this host was online (${opts.message})`,
  };
}

/**
 * Logs a warning at startup if the configured connectivity probe resolves to a private
 * address and no public probe is reachable.
 */
export async function warnIfProbePrivateAndNoInternet(
  connectivityUrl: string,
  internetUrl: string,
  probe: (url: string) => Promise<ConnectivityResult> = hasConnectivity,
  logger: { warn: (msg: string) => void } = console
): Promise<void> {
  let isPrivate = false;
  try {
    const target = await resolvePublicTarget(connectivityUrl, { allowPrivate: true });
    isPrivate = isPrivateAddress(target.address);
  } catch {
    const res = await probe(connectivityUrl);
    isPrivate = res.reachable && !res.public;
  }

  if (isPrivate) {
    const secondary = await probe(internetUrl);
    if (!secondary.reachable || !secondary.public) {
      logger.warn(
        `[reexecutor-agent] CONNECTIVITY_CHECK_URL (${connectivityUrl}) resolves to a private address and no public probe is reachable (${internetUrl}) — unreachable retrieval targets will not be judged as mismatches`
      );
    }
  }
}

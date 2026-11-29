import { createHmac } from "node:crypto";
import { sql, type Kysely, type Selectable } from "kysely";
import type { Database, WebhookDeliveryTable } from "@verity/db";
import { db } from "../../db.js";
import { resolvePublicTarget } from "./url-guard.js";
import { postPinned } from "./post-pinned.js";
import { backoffMs, MAX_DELIVERY_ATTEMPTS, shouldRetry } from "./retry-policy.js";

export function getUrlOrigin(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin;
  } catch {
    return "unknown";
  }
}

export function describeError(err: unknown): string {
  if (!err || typeof err !== "object") {
    return String(err);
  }

  const e = err as { message?: string; name?: string; cause?: unknown };
  const message = e.message || e.name || "unknown error";

  if (!e.cause) {
    return message;
  }

  const cause = e.cause as { code?: string; message?: string; errors?: unknown[] };
  if (Array.isArray(cause.errors) && cause.errors.length > 0) {
    const errorCodes = cause.errors
      .map((subErr) => {
        if (subErr && typeof subErr === "object") {
          const item = subErr as { code?: string; message?: string };
          return item.code || item.message;
        }
        return String(subErr);
      })
      .filter(Boolean);

    if (errorCodes.length > 0) {
      return `${message} (${errorCodes.join(", ")})`;
    }
  }

  const causeDetail = cause.code || cause.message;
  if (causeDetail) {
    return `${message} (${causeDetail})`;
  }

  return message;
}

export const DELIVERY_TIMEOUT_MS = 5_000;

/** A run of the retry worker claims at most this many rows... */
export const RETRY_BATCH_SIZE = 20;
/** ...and sends this many at once. */
export const RETRY_CONCURRENCY = 5;
/** How long a claimed row is hidden from other runs. A send takes at most two
 * DELIVERY_TIMEOUT_MS (name lookup, then the request), so a whole batch takes
 * at most RETRY_BATCH_SIZE / RETRY_CONCURRENCY of those: 40 s. */
export const RETRY_LEASE_MS = 120_000;
/** A `pending` row this old lost its first send, for example to a restart. */
const ORPHANED_AFTER_MS = 5 * 60_000;

/** How a request leaves the machine; the tests replace it. */
export const webhookTransport = { resolve: resolvePublicTarget, post: postPinned };

/** The name lookup has no timeout of its own. */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`not finished within ${ms / 1000}s`)), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export interface WebhookSubscriptionRecord {
  id: string;
  marketplace_id: string;
  url: string;
  secret: string;
  events: string[];
  active: boolean;
}

/** A delivery row that has been written but not sent yet. */
export interface EnqueuedWebhook {
  delivery: Selectable<WebhookDeliveryTable>;
  subscription: WebhookSubscriptionRecord;
}

/**
 * Writes a `pending` delivery row for every active subscription of the
 * marketplace that wants the event (transactional outbox). Pass the
 * transaction that makes the status change being announced, so the two commit
 * or roll back together, and hand the result to sendEnqueued() after commit.
 */
export async function enqueueWebhook(
  trx: Kysely<Database>,
  marketplaceId: string,
  eventType: string,
  payload: unknown
): Promise<EnqueuedWebhook[]> {
  const subs = await trx
    .selectFrom("webhook_subscription")
    .selectAll()
    .where("marketplace_id", "=", marketplaceId)
    .where("active", "=", true)
    .execute();

  const enqueued: EnqueuedWebhook[] = [];
  for (const subscription of subs.filter((s) => s.events.includes(eventType))) {
    const delivery = await trx
      .insertInto("webhook_delivery")
      .values({ subscription_id: subscription.id, event_type: eventType, payload: payload as any })
      .returningAll()
      .executeTakeFirstOrThrow();
    enqueued.push({ delivery, subscription });
  }
  return enqueued;
}

/**
 * Sends one delivery row and records the outcome on it: `delivered` on a 2xx,
 * otherwise `failed`, with `next_attempt_at` set while a retry is still due.
 * Every attempt is signed with a fresh timestamp under the same delivery id,
 * and re-runs the SSRF check with the checked address pinned for the request.
 */
export async function attemptDelivery({ delivery, subscription: sub }: EnqueuedWebhook): Promise<void> {
  const eventType = delivery.event_type;
  const deliveryId = delivery.id;
  const attempt = delivery.attempts + 1;
  const body = JSON.stringify({ event: eventType, data: delivery.payload });
  const origin = getUrlOrigin(sub.url);

  // Signed over timestamp, delivery id and body so a captured request cannot be
  // replayed later or under another delivery id.
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", sub.secret)
    .update(`${timestamp}.${deliveryId}.${body}`)
    .digest("hex");

  let statusCode: number | null = null;
  try {
    // Re-checked at send time: the host may resolve somewhere else now than
    // it did when the subscription was created. The request then connects to
    // the address that was checked, so it cannot resolve elsewhere in between.
    // No redirects, for the same reason.
    const target = await withDeadline(webhookTransport.resolve(sub.url), DELIVERY_TIMEOUT_MS);
    const res = await webhookTransport.post(target, {
      headers: {
        "content-type": "application/json",
        "x-verity-delivery": deliveryId,
        "x-verity-timestamp": timestamp,
        "x-verity-signature": signature,
      },
      body,
      timeoutMs: DELIVERY_TIMEOUT_MS,
    });
    statusCode = res.status;
    if (statusCode < 200 || statusCode >= 300) {
      console.error(`[webhook] delivery ${deliveryId} (${eventType}) to ${origin} failed: ${statusCode}`);
    }
  } catch (err) {
    try {
      console.error(`[webhook] delivery ${deliveryId} (${eventType}) to ${origin} failed: ${describeError(err)}`);
    } catch (logErr) {
      console.error(`[webhook] delivery ${deliveryId} (${eventType}) to ${origin} failed: logging error`, logErr);
    }
  }

  const delivered = statusCode !== null && statusCode >= 200 && statusCode < 300;
  const retry = !delivered && shouldRetry(statusCode) && attempt < MAX_DELIVERY_ATTEMPTS;
  try {
    await db
      .updateTable("webhook_delivery")
      .set({
        status: delivered ? "delivered" : "failed",
        attempts: attempt,
        last_attempt_at: new Date(),
        response_code: statusCode,
        next_attempt_at: retry ? new Date(Date.now() + backoffMs(attempt)) : null,
      })
      .where("id", "=", deliveryId)
      .execute();
  } catch (dbErr) {
    console.error(`[webhook] failed to record attempt for delivery ${deliveryId}:`, dbErr);
  }
}

/**
 * Claims up to RETRY_BATCH_SIZE rows that are owed a send, for subscriptions
 * that are still active: `failed` rows whose backoff has passed, and `pending`
 * rows old enough that their first send cannot still be running. Claiming
 * pushes next_attempt_at out by the lease, so no other run takes the row while
 * this one sends it, and a run that dies leaves it to be picked up again.
 */
async function claimDueDeliveries(): Promise<EnqueuedWebhook[]> {
  const now = new Date();
  const orphanedBefore = new Date(now.getTime() - ORPHANED_AFTER_MS);

  return db.transaction().execute(async (trx) => {
    const due = await trx
      .selectFrom("webhook_delivery")
      .innerJoin("webhook_subscription", "webhook_subscription.id", "webhook_delivery.subscription_id")
      .select("webhook_delivery.id")
      .where("webhook_subscription.active", "=", true)
      .where("webhook_delivery.attempts", "<", MAX_DELIVERY_ATTEMPTS)
      .where((eb) =>
        eb.or([
          eb.and([
            eb("webhook_delivery.status", "=", "failed"),
            eb("webhook_delivery.next_attempt_at", "<=", now),
          ]),
          eb.and([
            eb("webhook_delivery.status", "=", "pending"),
            eb("webhook_delivery.created_at", "<", orphanedBefore),
            eb.or([
              eb("webhook_delivery.next_attempt_at", "is", null),
              eb("webhook_delivery.next_attempt_at", "<=", now),
            ]),
          ]),
        ])
      )
      .orderBy(sql`coalesce(webhook_delivery.next_attempt_at, webhook_delivery.created_at)`)
      .limit(RETRY_BATCH_SIZE)
      .forUpdate(["webhook_delivery"])
      .skipLocked()
      .execute();
    if (due.length === 0) return [];

    const deliveries = await trx
      .updateTable("webhook_delivery")
      .set({ next_attempt_at: new Date(now.getTime() + RETRY_LEASE_MS) })
      .where("id", "in", due.map((d) => d.id))
      .returningAll()
      .execute();
    const subscriptions = await trx
      .selectFrom("webhook_subscription")
      .selectAll()
      .where("id", "in", [...new Set(deliveries.map((d) => d.subscription_id))])
      .execute();
    const byId = new Map(subscriptions.map((s) => [s.id, s]));
    return deliveries.map((delivery) => ({ delivery, subscription: byId.get(delivery.subscription_id)! }));
  });
}

/** One retry pass: claim, then send with bounded concurrency. Returns how many
 * deliveries were attempted. */
export async function retryWebhooksOnce(): Promise<number> {
  const queue = await claimDueDeliveries();
  const claimed = queue.length;
  await Promise.all(
    Array.from({ length: RETRY_CONCURRENCY }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        await attemptDelivery(item);
      }
    })
  );
  return claimed;
}

/**
 * Sends freshly committed deliveries concurrently without blocking the caller.
 * If the process exits while they are in flight, their rows stay `pending`
 * and the retry worker picks them up.
 */
export function sendEnqueued(
  enqueued: EnqueuedWebhook[],
  send: (item: EnqueuedWebhook) => Promise<void> = attemptDelivery
): void {
  void Promise.allSettled(
    enqueued.map((item) =>
      send(item).catch((err) => {
        console.error(
          `[webhook] unhandled error delivering event ${item.delivery.event_type} to subscription ${item.subscription.id}:`,
          err
        );
      })
    )
  );
}

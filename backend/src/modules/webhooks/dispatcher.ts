import { createHmac } from "node:crypto";
import type { Kysely, Selectable } from "kysely";
import type { Database, WebhookDeliveryTable } from "@verity/db";
import { db } from "../../db.js";
import { resolvePublicTarget } from "./url-guard.js";
import { postPinned } from "./post-pinned.js";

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
 * Sends one enqueued delivery and records the outcome on its row.
 * Handles SSRF guard checking with the checked address pinned for the request,
 * an overall per-request timeout, and database status tracking.
 */
export async function attemptDelivery({ delivery, subscription: sub }: EnqueuedWebhook): Promise<void> {
  const eventType = delivery.event_type;
  const deliveryId = delivery.id;
  const body = JSON.stringify({ event: eventType, data: delivery.payload });
  const origin = getUrlOrigin(sub.url);

  // Signed over timestamp, delivery id and body so a captured request cannot be
  // replayed later or under another delivery id.
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", sub.secret)
    .update(`${timestamp}.${deliveryId}.${body}`)
    .digest("hex");

  try {
    // Re-checked at send time: the host may resolve somewhere else now than
    // it did when the subscription was created. The request then connects to
    // the address that was checked, so it cannot resolve elsewhere in between.
    // No redirects, for the same reason.
    const target = await resolvePublicTarget(sub.url);
    const res = await postPinned(target, {
      headers: {
        "content-type": "application/json",
        "x-verity-delivery": deliveryId,
        "x-verity-timestamp": timestamp,
        "x-verity-signature": signature,
      },
      body,
      timeoutMs: DELIVERY_TIMEOUT_MS,
    });

    const statusCode = res.status;
    const isOk = statusCode >= 200 && statusCode < 300;

    await db
      .updateTable("webhook_delivery")
      .set({
        status: isOk ? "delivered" : "failed",
        attempts: 1,
        last_attempt_at: new Date(),
        response_code: statusCode,
      })
      .where("id", "=", deliveryId)
      .execute();

    if (!isOk) {
      console.error(
        `[webhook] delivery ${deliveryId} (${eventType}) to ${origin} failed: ${statusCode}`
      );
    }
  } catch (err) {
    try {
      await db
        .updateTable("webhook_delivery")
        .set({ status: "failed", attempts: 1, last_attempt_at: new Date() })
        .where("id", "=", deliveryId)
        .execute();
    } catch (dbErr) {
      console.error(`[webhook] failed to record failure for delivery ${deliveryId}:`, dbErr);
    }

    try {
      const reason = describeError(err);
      console.error(
        `[webhook] delivery ${deliveryId} (${eventType}) to ${origin} failed: ${reason}`
      );
    } catch (logErr) {
      console.error(`[webhook] delivery ${deliveryId} (${eventType}) to ${origin} failed: logging error`, logErr);
    }
  }
}

/**
 * Sends freshly committed deliveries concurrently without blocking the caller.
 * If the process exits while they are in flight, their rows stay `pending`
 * (webhooks are delivered once with no retry).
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

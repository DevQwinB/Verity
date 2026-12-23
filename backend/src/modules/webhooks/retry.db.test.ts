import "../../test/env-setup.js";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Insertable } from "kysely";
import type { WebhookDeliveryTable } from "@verity/db";
import { dbTests, reset, setupTestDb, teardownTestDb } from "../../test/db-harness.js";
import { insertMarketplace, subscribe } from "../../test/db-fixtures.js";
import { db } from "../../db.js";
import {
  attemptDelivery,
  retryWebhooksOnce,
  RETRY_BATCH_SIZE,
  RETRY_CONCURRENCY,
  webhookTransport,
} from "./dispatcher.js";
import { MAX_DELIVERY_ATTEMPTS } from "./retry-policy.js";

/** What the receiver does with each request: a status code, or a thrown error. */
let receiver: (deliveryId: string) => Promise<number>;
const received: string[] = [];

webhookTransport.resolve = async (url) => ({ url: new URL(url), address: "192.0.2.1", family: 4 });
webhookTransport.post = async (_target, { headers }) => {
  const id = headers["x-verity-delivery"];
  received.push(id);
  return { status: await receiver(id) };
};

before(async () => {
  if (!dbTests.skip) await setupTestDb();
});
after(async () => {
  if (!dbTests.skip) await teardownTestDb();
});

let subscriptionId: string;
beforeEach(async () => {
  if (dbTests.skip) return;
  await reset();
  received.length = 0;
  receiver = async () => 200;
  subscriptionId = await subscribe(await insertMarketplace(), ["submission.verified"]);
});

const ago = (ms: number) => new Date(Date.now() - ms);
const ahead = (ms: number) => new Date(Date.now() + ms);
const MINUTE = 60_000;

async function delivery(values: Partial<Insertable<WebhookDeliveryTable>> = {}): Promise<string> {
  const row = await db
    .insertInto("webhook_delivery")
    .values({ subscription_id: subscriptionId, event_type: "submission.verified", payload: { n: 1 }, ...values })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

const row = (id: string) =>
  db.selectFrom("webhook_delivery").selectAll().where("id", "=", id).executeTakeFirstOrThrow();

/** Makes the row due again without waiting out its backoff. */
const makeDue = (id: string) =>
  db.updateTable("webhook_delivery").set({ next_attempt_at: ago(1000) }).where("id", "=", id).execute();

test("the claim takes orphaned pending and due failed rows, and nothing else", dbTests, async () => {
  await delivery(); // fresh pending: its first send may still be running
  const orphaned = await delivery({ created_at: ago(10 * MINUTE) });
  await delivery({ created_at: ago(10 * MINUTE), next_attempt_at: ahead(MINUTE) }); // leased pending
  const orphanedAgain = await delivery({ created_at: ago(10 * MINUTE), next_attempt_at: ago(1000) }); // lease ran out
  const due = await delivery({ status: "failed", attempts: 1, next_attempt_at: ago(1000) });
  await delivery({ status: "failed", attempts: 1, next_attempt_at: ahead(MINUTE) }); // backing off
  await delivery({ status: "failed", attempts: 1 }); // given up
  await delivery({ status: "failed", attempts: MAX_DELIVERY_ATTEMPTS, next_attempt_at: ago(1000) });
  await delivery({ status: "delivered", attempts: 1, created_at: ago(10 * MINUTE) });

  assert.equal(await retryWebhooksOnce(), 3);
  assert.deepEqual([...received].sort(), [orphaned, orphanedAgain, due].sort());
});

test("an inactive subscription is not retried", dbTests, async () => {
  await delivery({ status: "failed", attempts: 1, next_attempt_at: ago(1000) });
  await db.updateTable("webhook_subscription").set({ active: false }).execute();

  assert.equal(await retryWebhooksOnce(), 0);
  assert.deepEqual(received, []);
});

test("overlapping runs send a claimed row once", dbTests, async () => {
  await delivery({ created_at: ago(10 * MINUTE) });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  // Only the first send is held open, so a second send would not hang the test.
  receiver = async () => {
    if (received.length === 1) await held;
    return 200;
  };

  const first = retryWebhooksOnce();
  while (received.length === 0) await new Promise((r) => setTimeout(r, 10));
  // The first run has committed its claim and is still sending.
  assert.equal(await retryWebhooksOnce(), 0);
  release();
  assert.equal(await first, 1);
  assert.equal(received.length, 1);
});

test("5xx and timeouts back off further each time under one delivery id, and a 2xx stops", dbTests, async () => {
  const id = await delivery({ status: "failed", attempts: 0, next_attempt_at: ago(1000) });
  const answers: Array<() => number> = [
    () => 503,
    () => {
      throw new Error("not finished within 5s");
    },
    () => 200,
  ];
  receiver = async () => answers.shift()!();

  const delays: number[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const sentAt = Date.now();
    assert.equal(await retryWebhooksOnce(), 1);
    const after = await row(id);
    assert.equal(after.status, "failed");
    assert.equal(after.attempts, attempt);
    delays.push(after.next_attempt_at!.getTime() - sentAt);
    assert.equal(await retryWebhooksOnce(), 0, "not due until the backoff has passed");
    await makeDue(id);
  }
  assert.ok(delays[0] >= MINUTE && delays[1] >= 2 * MINUTE && delays[1] > delays[0], String(delays));

  assert.equal(await retryWebhooksOnce(), 1);
  const done = await row(id);
  assert.equal(done.status, "delivered");
  assert.equal(done.response_code, 200);
  assert.equal(done.next_attempt_at, null);
  assert.deepEqual(received, [id, id, id]);
});

test("a permanent 4xx and the last allowed attempt are not scheduled again", dbTests, async () => {
  receiver = async () => 404;
  const rejected = await delivery({ status: "failed", attempts: 1, next_attempt_at: ago(1000) });
  await retryWebhooksOnce();
  assert.equal((await row(rejected)).next_attempt_at, null);

  receiver = async () => 500;
  const exhausted = await delivery({
    status: "failed",
    attempts: MAX_DELIVERY_ATTEMPTS - 1,
    next_attempt_at: ago(1000),
  });
  await retryWebhooksOnce();
  const last = await row(exhausted);
  assert.equal(last.attempts, MAX_DELIVERY_ATTEMPTS);
  assert.equal(last.status, "failed");
  assert.equal(last.next_attempt_at, null);
});

test("a failed first attempt is scheduled for retry", dbTests, async () => {
  receiver = async () => 429;
  const id = await delivery();
  const subscription = await db.selectFrom("webhook_subscription").selectAll().executeTakeFirstOrThrow();

  await attemptDelivery({ delivery: await row(id), subscription });

  const after = await row(id);
  assert.equal(after.attempts, 1);
  assert.ok(after.next_attempt_at!.getTime() > Date.now());
});

test("a run claims a bounded batch and sends a few at a time", dbTests, async () => {
  for (let i = 0; i < RETRY_BATCH_SIZE + 3; i++) await delivery({ created_at: ago(10 * MINUTE) });
  let inFlight = 0;
  let peak = 0;
  receiver = async () => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((r) => setTimeout(r, 20));
    inFlight--;
    return 200;
  };

  assert.equal(await retryWebhooksOnce(), RETRY_BATCH_SIZE);
  assert.equal(received.length, RETRY_BATCH_SIZE);
  assert.equal(peak, RETRY_CONCURRENCY);
});

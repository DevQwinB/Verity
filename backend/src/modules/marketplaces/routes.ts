import type { FastifyInstance, FastifyReply } from "fastify";
import { sql, type Kysely } from "kysely";
import type { Database } from "@verity/db";
import { z } from "zod";
import { requireAuth } from "../../auth/plugin.js";
import { db } from "../../db.js";
import { HttpError } from "../../http-error.js";
import { assertPublicHttpUrl } from "../webhooks/url-guard.js";

/** The events the backend actually dispatches. Keep in step with the
 * indexer (disputed) and verdict.ts (verified, slashed, expired_unverified). */
export const WEBHOOK_EVENTS = [
  "submission.verified",
  "submission.slashed",
  "submission.expired_unverified",
  "submission.disputed",
] as const;

export const createWebhookBody = z.object({
  url: z.string().url().max(2048),
  secret: z.string().min(8).max(256),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1),
});

/** Every verdict event is delivered to each matching subscription, so the
 * number of subscriptions bounds the outbound requests one event can cause. */
export const MAX_WEBHOOKS_PER_MARKETPLACE = 10;

const webhookColumns = ["id", "url", "events", "active", "created_at"] as const;

/** Display name a marketplace's owner may give it. It is repeated in every row
 * of the verification-rates report, so it is bounded. */
export const marketplaceBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
});

/** True when the caller owns the marketplace; otherwise sets the 403 reply. */
async function ownsMarketplace(
  marketplaceId: string,
  account: string | undefined,
  reply: FastifyReply,
  database: Kysely<Database> = db
) {
  const marketplace = await database
    .selectFrom("marketplace")
    .select(["stellar_account"])
    .where("id", "=", marketplaceId)
    .executeTakeFirst();
  if (!marketplace || marketplace.stellar_account !== account) {
    reply.code(403);
    return false;
  }
  return true;
}

const notOwnerError = { error: "only the marketplace's own account can manage its webhooks" };

/** The owner naming their marketplace: creates it, or renames the one that
 * exists. `xmax` is 0 only for a row this statement inserted, which tells the
 * two apart without a separate, racy lookup. */
async function setMarketplaceName(account: string, name: string, database: Kysely<Database> = db) {
  const { created, ...row } = await database
    .insertInto("marketplace")
    .values({ stellar_account: account, name })
    .onConflict((oc) => oc.column("stellar_account").doUpdateSet({ name }))
    .returningAll()
    .returning(sql<boolean>`xmax = 0`.as("created"))
    .executeTakeFirstOrThrow();

  return { row, created };
}

/** Never renames: submitting work must not overwrite a chosen name. */
async function upsertMarketplace(account: string, name: string, database: Kysely<Database> = db) {
  const inserted = await database
    .insertInto("marketplace")
    .values({ stellar_account: account, name })
    .onConflict((oc) => oc.column("stellar_account").doNothing())
    .returningAll()
    .executeTakeFirst();

  if (inserted) {
    return { row: inserted, created: true };
  }

  const existing = await database
    .selectFrom("marketplace")
    .selectAll()
    .where("stellar_account", "=", account)
    .executeTakeFirstOrThrow();

  return { row: existing, created: false };
}

export async function marketplacesRoutes(app: FastifyInstance, opts?: { db?: Kysely<Database> }) {
  const database = opts?.db ?? db;

  app.post("/v1/marketplaces", { preHandler: requireAuth }, async (req, reply) => {
    const body = marketplaceBodySchema.parse(req.body);
    const account = req.stellarAccount!;
    const { row, created } = await setMarketplaceName(account, body.name, database);
    if (created) {
      reply.code(201);
    }
    return row;
  });

  app.post("/v1/marketplaces/:id/webhooks", { preHandler: requireAuth }, async (req, reply) => {
    const params = z.object({ id: z.string().uuid() }).parse(req.params);
    const body = createWebhookBody.parse(req.body);
    if (!(await ownsMarketplace(params.id, req.stellarAccount, reply, database))) return notOwnerError;
    // Verify target URL is public before taking a database transaction lock
    await assertPublicHttpUrl(body.url);

    const row = await database.transaction().execute(async (trx) => {
      // Hold a row lock on the marketplace row so concurrent registrations for
      // this marketplace are serialized and cannot race past the cap.
      await trx
        .selectFrom("marketplace")
        .select("id")
        .where("id", "=", params.id)
        .forUpdate()
        .executeTakeFirstOrThrow();

      const { count } = await trx
        .selectFrom("webhook_subscription")
        .select((eb) => eb.fn.countAll().as("count"))
        .where("marketplace_id", "=", params.id)
        .executeTakeFirstOrThrow();
      if (Number(count) >= MAX_WEBHOOKS_PER_MARKETPLACE) {
        throw new HttpError(
          409,
          `a marketplace can have at most ${MAX_WEBHOOKS_PER_MARKETPLACE} webhook subscriptions; delete an existing subscription to free a slot`
        );
      }
      return trx
        .insertInto("webhook_subscription")
        .values({
          marketplace_id: params.id,
          url: body.url,
          secret: body.secret,
          events: [...new Set(body.events)],
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    });

    reply.code(201);
    return row;
  });

  // Explicit columns: selectAll() would leak each subscription's secret.
  app.get("/v1/marketplaces/:id/webhooks", { preHandler: requireAuth }, async (req, reply) => {
    const params = z.object({ id: z.string().uuid() }).parse(req.params);
    if (!(await ownsMarketplace(params.id, req.stellarAccount, reply, database))) return notOwnerError;
    return database
      .selectFrom("webhook_subscription")
      .select([...webhookColumns])
      .where("marketplace_id", "=", params.id)
      .orderBy("created_at")
      .execute();
  });

  app.patch("/v1/marketplaces/:id/webhooks/:webhookId", { preHandler: requireAuth }, async (req, reply) => {
    const params = z.object({ id: z.string().uuid(), webhookId: z.string().uuid() }).parse(req.params);
    const body = z.object({ active: z.boolean() }).parse(req.body);
    if (!(await ownsMarketplace(params.id, req.stellarAccount, reply, database))) return notOwnerError;
    const row = await database
      .updateTable("webhook_subscription")
      .set({ active: body.active })
      .where("id", "=", params.webhookId)
      .where("marketplace_id", "=", params.id)
      .returning([...webhookColumns])
      .executeTakeFirst();
    if (!row) {
      reply.code(404);
      return { error: "webhook not found" };
    }
    return row;
  });

  app.delete("/v1/marketplaces/:id/webhooks/:webhookId", { preHandler: requireAuth }, async (req, reply) => {
    const params = z.object({ id: z.string().uuid(), webhookId: z.string().uuid() }).parse(req.params);
    if (!(await ownsMarketplace(params.id, req.stellarAccount, reply, database))) return notOwnerError;
    const deleted = await database
      .deleteFrom("webhook_subscription")
      .where("id", "=", params.webhookId)
      .where("marketplace_id", "=", params.id)
      .returning("id")
      .executeTakeFirst();
    if (!deleted) {
      reply.code(404);
      return { error: "webhook not found" };
    }
    reply.code(204);
    return;
  });
}

export async function findOrCreateMarketplaceForAccount(account: string, database: Kysely<Database> = db) {
  const { row } = await upsertMarketplace(account, account, database);
  return row;
}

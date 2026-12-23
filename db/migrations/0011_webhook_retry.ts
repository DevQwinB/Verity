import type { Kysely } from "kysely";

export async function up(db: Kysely<any>): Promise<void> {
  // When the retry worker may next send the row; null once it never will.
  await db.schema.alterTable("webhook_delivery").addColumn("next_attempt_at", "timestamptz").execute();

  await db.schema
    .createIndex("webhook_delivery_retry_idx")
    .on("webhook_delivery")
    .columns(["status", "next_attempt_at"])
    .where((eb) => eb("status", "in", ["pending", "failed"]))
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropIndex("webhook_delivery_retry_idx").execute();
  await db.schema.alterTable("webhook_delivery").dropColumn("next_attempt_at").execute();
}

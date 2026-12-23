import type { Kysely } from "kysely";

export async function up(db: Kysely<any>): Promise<void> {
  // Hash of the ledger the submit transaction landed in: the part of the
  // assignment seed nobody knows when signing.
  await db.schema.alterTable("submission").addColumn("assignment_entropy", "text").execute();
  // replay already stores its seed; spot-checks have to be reproducible too.
  await db.schema.alterTable("spot_check").addColumn("assignment_seed", "text").execute();
  // The candidates in ranked order at assignment time, so the choice can be audited.
  await db.schema.alterTable("replay").addColumn("candidate_accounts", "jsonb").execute();
  await db.schema.alterTable("spot_check").addColumn("candidate_accounts", "jsonb").execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable("spot_check").dropColumn("candidate_accounts").execute();
  await db.schema.alterTable("replay").dropColumn("candidate_accounts").execute();
  await db.schema.alterTable("spot_check").dropColumn("assignment_seed").execute();
  await db.schema.alterTable("submission").dropColumn("assignment_entropy").execute();
}

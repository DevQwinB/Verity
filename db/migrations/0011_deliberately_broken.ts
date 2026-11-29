import { Kysely, sql } from "kysely";

// Temporary: proves that the migrations job fails on a broken migration.
export async function up(db: Kysely<any>): Promise<void> {
  await sql`alter table table_that_does_not_exist add column x int`.execute(db);
}

export async function down(): Promise<void> {}

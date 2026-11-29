import { createDb } from "@verity/db";
import { env } from "./config/env.js";

export let db = createDb(env.DATABASE_URL);

/** Points every module at another database. Only the database-backed tests use
 * this; importers see the new value through the live binding. */
export function setDb(next: typeof db): void {
  db = next;
}

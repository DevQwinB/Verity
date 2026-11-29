import "./env-setup.js";
import { Keypair } from "@stellar/stellar-sdk";
import type { Insertable } from "kysely";
import type { ReexecutorTable, SubmissionTable } from "@verity/db";
import { db } from "../db.js";

export const newAccount = () => Keypair.random().publicKey();

export async function insertMarketplace(): Promise<string> {
  const row = await db
    .insertInto("marketplace")
    .values({ stellar_account: newAccount(), name: "Test Marketplace" })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

export async function insertSubmission(
  marketplaceId: string,
  overrides: Partial<Insertable<SubmissionTable>> = {}
) {
  return db
    .insertInto("submission")
    .values({
      escrow_ref: "00".repeat(32),
      marketplace_id: marketplaceId,
      agent_id: newAccount(),
      task_type: "deterministic",
      input_hash: "11".repeat(32),
      claimed_output_hash: "22".repeat(32),
      bond_amount: "100",
      bond_asset: "native",
      escrow_value: "1000",
      challenge_window_s: 300,
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** A staked, approved re-executor whose worker polled just now. */
export async function insertReexecutor(overrides: Partial<Insertable<ReexecutorTable>> = {}) {
  return db
    .insertInto("reexecutor")
    .values({
      stellar_account: newAccount(),
      stake_amount: "5000",
      stake_asset: "native",
      active: true,
      approved: true,
      last_seen_at: new Date(),
      ...overrides,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

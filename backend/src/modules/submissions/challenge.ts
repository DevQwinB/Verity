import type { Insertable } from "kysely";
import type { ChallengeTable } from "@verity/db";
import { db } from "../../db.js";
import { enqueueWebhook, sendEnqueued } from "../webhooks/dispatcher.js";

/** Single writer for "a challenge was opened", used by the challenge_opened
 * event handler and the scheduler's reconcile pass. The challenge row, the move
 * to `disputed` and the `submission.disputed` delivery rows commit together;
 * sending happens after the commit. Only the call that inserts the challenge
 * row announces it. Returns whether this call did. */
export async function recordOpenedChallenge(params: {
  challenge: Insertable<ChallengeTable>;
  marketplaceId: string;
  markDisputed: boolean;
}): Promise<boolean> {
  const { challenge, marketplaceId, markDisputed } = params;
  const submissionId = challenge.submission_id;

  const { inserted, enqueued } = await db.transaction().execute(async (trx) => {
    const inserted = await trx
      .insertInto("challenge")
      .values(challenge)
      .onConflict((oc) => oc.doNothing())
      .returningAll()
      .executeTakeFirst();
    if (markDisputed) {
      await trx
        .updateTable("submission")
        .set({ status: "disputed", updated_at: new Date() })
        .where("id", "=", submissionId)
        .where("status", "=", "pending")
        .execute();
    }
    const enqueued = inserted
      ? await enqueueWebhook(trx, marketplaceId, "submission.disputed", {
          submission_id: submissionId,
          status: "disputed",
          tx_hash: challenge.chain_tx_hash ?? null,
        })
      : [];
    return { inserted: Boolean(inserted), enqueued };
  });

  sendEnqueued(enqueued);
  return inserted;
}

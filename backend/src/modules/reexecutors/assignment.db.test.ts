import "../../test/env-setup.js";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { dbTests, reset, setupTestDb, teardownTestDb } from "../../test/db-harness.js";
import { insertMarketplace, insertReexecutor, insertSubmission, newAccount } from "../../test/db-fixtures.js";
import { db } from "../../db.js";
import { gateConfigSource } from "../../chain/config.js";
import { assignReplayJobs, escalateToFullReplay, topUpAssignments } from "./assignment.js";

gateConfigSource.fetch = async () =>
  ({ quorum_min_reexecutors: 2, reexecutor_allowlist: false, min_stake_floor: 1000n }) as any;

before(async () => {
  if (!dbTests.skip) await setupTestDb();
});
after(async () => {
  if (!dbTests.skip) await teardownTestDb();
});
beforeEach(async () => {
  if (!dbTests.skip) await reset();
});

/** A submission whose agent is itself a live, staked re-executor. */
async function stakedAgentSubmission(taskType: "deterministic" | "retrieval") {
  const agent = newAccount();
  const own = await insertReexecutor({ stellar_account: agent });
  const sub = await insertSubmission(await insertMarketplace(), {
    agent_id: agent,
    task_type: taskType,
    chain_submission_id: "1",
  });
  return { sub, own };
}

const assignees = async (table: "replay" | "spot_check") =>
  (await db.selectFrom(table).select("reexecutor_id").execute()).map((r) => r.reexecutor_id).sort();

test("a replay quorum never includes the submitting agent", dbTests, async () => {
  const { sub } = await stakedAgentSubmission("deterministic");
  const others = [(await insertReexecutor()).id, (await insertReexecutor()).id].sort();

  await assignReplayJobs({
    submissionId: sub.id,
    chainSubmissionId: "1",
    agentId: sub.agent_id,
    taskType: "deterministic",
  });
  await topUpAssignments();

  assert.deepEqual(await assignees("replay"), others);
});

test("neither the spot-check, its top-up nor an escalation picks the submitting agent", dbTests, async () => {
  const { sub } = await stakedAgentSubmission("retrieval");

  // The agent is the only re-executor online: the seat stays empty.
  await assignReplayJobs({
    submissionId: sub.id,
    chainSubmissionId: "1",
    agentId: sub.agent_id,
    taskType: "retrieval",
  });
  assert.equal(await topUpAssignments(), 0);
  await escalateToFullReplay(sub.id);
  assert.deepEqual(await assignees("spot_check"), []);
  assert.deepEqual(await assignees("replay"), []);

  await db.updateTable("submission").set({ full_replay_requested_at: null }).execute();
  const other = (await insertReexecutor()).id;
  assert.equal(await topUpAssignments(), 1);
  assert.deepEqual(await assignees("spot_check"), [other]);
});

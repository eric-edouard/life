import { expect, setDefaultTimeout, test } from "bun:test";
import { tmpdir } from "node:os";
import {
  isRunning,
  made,
  rowFor,
} from "../../../fixtures/fake-acp-runtime-fixture";
import { MIN } from "../../core/clock";
import { untilAnswers } from "../../core/proc";
import { register } from "../agent-actions";
import { BEGIN_WITHIN_MS } from "../agent-wait";
import { tick, wakeDue } from "../desk-clock";
import { doorOf } from "../door-keys";
import { advance, setup } from "../test-desk";
import { acpRuntime } from "./acp-runtime";

setDefaultTimeout(30_000);

/** A desk whose one runtime is the fake agent's; `brief` steers it. */
function deskWith(brief: string) {
  const t = setup();
  const dir = made();
  t.desk.runtimes = { fake: acpRuntime(rowFor(dir)) };
  const id = register(t.desk, { brief, folder: tmpdir(), runtime: "fake" });
  return { ...t, dir, id };
}

test("through the desk: a first turn that never begins ends its agent not started after the begin limit, its adapter gone", async () => {
  const { desk, dir, id } = deskWith("Test brief [hang]");
  await wakeDue(desk);
  advance(BEGIN_WITHIN_MS + MIN);
  await tick(desk, false);
  expect(
    desk.db
      .query(
        "select status, why_not_started from agent join assignment on agent_id = agent.id where agent.id = ?"
      )
      .get(id)
  ).toEqual({
    status: "ended",
    why_not_started: "it did not begin within 5 minutes",
  });
  await untilAnswers(
    async () => !isRunning(dir) || undefined,
    "the adapter ending",
    20_000,
    50
  );
  expect(isRunning(dir)).toBe(false);
});

test("through the desk: a failed first turn's why reaches the store", async () => {
  const { desk, id } = deskWith("Test brief [fail]");
  await wakeDue(desk);
  const whyOf = () =>
    desk.db
      .query<{ why_not_started: string | null }, [string]>(
        "select why_not_started from assignment where agent_id = ?"
      )
      .get(id)?.why_not_started;
  await untilAnswers(
    async () => whyOf() || undefined,
    "the failed turn's why",
    20_000,
    50
  );
  const row = desk.db
    .query<{ why_not_started: string | null }, [string]>(
      "select why_not_started from assignment where agent_id = ?"
    )
    .get(id);
  expect(row?.why_not_started).toContain("boom");
  expect(doorOf(id).key).toBeString();
});

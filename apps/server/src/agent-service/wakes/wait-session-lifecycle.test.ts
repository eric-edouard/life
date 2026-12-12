import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  agentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { takeOwned } from "../../core/lock";
import { flagsOf } from "../../host/agents/agents-now";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { LOCK } from "../../memory/store/memory-lock";
import { endLostTurns } from "../agent-turns/recover-agent-turns";
import {
  endAssignment,
  setWait,
  writeNotes,
} from "../assignments/assignment-writes";
import {
  advance,
  ahead,
  flush,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "./wake-due";

test("W15: while he runs the session himself, the agent waits; its old wait still fires after", async () => {
  const { agentService, fake, turns, waiting } = setup();
  const id = await waiting(HOUR);
  const s = fake.sessions.get(agentOf(agentService.db, id)?.session ?? "");
  if (s) {
    s.running = true;
  }
  advance(HOUR + MIN);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(1);
  if (s) {
    s.running = false;
  }
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: null });
});

test("a run's end ends its turn, once: the lost-turn check leaves a healthy watched run alone", async () => {
  const { agentService, fake, turns, waiting } = setup();
  const id = await waiting();
  advance(HOUR);
  await wakeDue(agentService);
  const ref = agentOf(agentService.db, id)?.session ?? "";
  await setWait(agentService, on(agentService, id), {
    events: [],
    reason: "r",
    until: ahead(HOUR),
  });
  await endLostTurns(agentService);
  expect(openTurn(agentService.db, id)).not.toBeNull();
  fake.exit(ref);
  await flush();
  expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: "waited" });
});

test("W16: a wake into a session that is gone starts a fresh one from the packet; the old link stays", async () => {
  const { agentService, fake, waiting } = setup();
  const id = await waiting();
  const old = agentOf(agentService.db, id);
  expect(fake.said.at(-1)?.title).toBe("Agent: Test brief: follow up with Ana");
  fake.sessions.delete(old?.session ?? "");
  writeNotes(
    agentService,
    on(agentService, id),
    "Test notes: Ana may answer Friday"
  );
  seeding(agentService.db).run("update agent set name = 'Ana' where id = ?", [
    id,
  ]);
  advance(HOUR);
  await wakeDue(agentService);
  const now = agentOf(agentService.db, id);
  expect(now?.session).not.toBe(old?.session);
  expect(fake.said.at(-1)?.rules).toContain("Test brief");
  expect(fake.said.at(-1)?.message).toContain("Ana may answer Friday");
  // A session's title is "Agent: " and the name he gave it, else its brief's first line (the first session's, above).
  expect(fake.said.at(-1)?.title).toBe("Agent: Ana");
  expect(
    agentService.db
      .query(
        "select link, why_ended from session where agent_id = ? order by rowid"
      )
      .all(id)
  ).toEqual([
    { link: old?.link, why_ended: "fresh" },
    { link: now?.link, why_ended: null },
  ]);
});

test("W17: a turn silent for 61 minutes is flagged, never killed", async () => {
  const { agentService, fake, waiting } = setup();
  const id = await waiting();
  advance(HOUR);
  await wakeDue(agentService);
  advance(61 * MIN);
  await wakeDue(agentService);
  const open = openTurn(agentService.db, id);
  expect(flagsOf(null, open, 0, clock().getTime()).silent).toBe(true);
  expect(open).not.toBeNull();
  expect(
    fake.sessions.get(agentOf(agentService.db, id)?.session ?? "")?.running
  ).toBe(true);
});

test("W18: wakes run while the night holds the memory lock", async () => {
  const { agentService, turns, waiting } = setup();
  const id = await waiting();
  expect(takeOwned(LOCK, "nightly")).not.toBeNull();
  try {
    advance(HOUR);
    await wakeDue(agentService);
    expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: null });
  } finally {
    rmSync(LOCK, { force: true });
  }
});

test("W20: finish_assignment ends the agent and withdraws its open request", async () => {
  const { agentService, end, fake, turns, waiting } = setup();
  const id = await waiting();
  const asked = await submitOwnerRequest("desk", {
    agent: id,
    context: "A made-up reason to ask.",
    deadline: ahead(DAY),
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    question: "Test: send the made-up reply to Ana?",
    title: "a test",
  });
  fake.sessions.delete(agentOf(agentService.db, id)?.session ?? "");
  advance(HOUR);
  await wakeDue(agentService);
  expect(fake.said.at(-1)?.message).toContain(asked.id);
  await endAssignment(agentService, on(agentService, id), "done");
  await end(id);
  expect(agentOf(agentService.db, id)?.status).toBe("ended");
  expect(agentQuestionsNow().find((d) => d.id === asked.id)?.state).toBe(
    "withdrawn"
  );
  expect(turns(id).at(-1)?.outcome).toBe("finished");
  advance(DAY);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(2);
});

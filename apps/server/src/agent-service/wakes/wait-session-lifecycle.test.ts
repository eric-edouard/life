import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import {
  agentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { queuedEvents } from "../../agent-service-reads/turn-event-reads";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { takeOwned } from "../../core/lock";
import { MESSAGE_RECEIVED } from "../../events/events";
import { flagsOf } from "../../host/agents/agents-now";
import { lookForMatterWaits } from "../../host/matters/matter-waits";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { LOCK } from "../../memory/store/memory-lock";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import { endLostTurns } from "../agent-turns/recover-agent-turns";
import {
  endAssignment,
  register,
  replaceMatterWorkNotes,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import { resumeAgent, stopAgent } from "../store/agent-session-writes";
import {
  advance,
  ahead,
  asgOf,
  flush,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";
import { routeMatterWakes } from "./arrival-route";
import { wakeDue } from "./wake-due";

test("W15: while the T3 session already has an active turn, the agent waits; its old wait still fires after", async () => {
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
  await setAssignmentWakeConditions(agentService, on(agentService, id), {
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

const seedW16WaitingAgent = async (
  ctx: ReturnType<typeof setup>,
  matterId: string
): Promise<{
  firstTitle: string | undefined;
  id: string;
  old: ReturnType<typeof agentOf>;
}> => {
  appendMatterEvent({
    at: clock().toISOString(),
    by: "owner",
    goal: "Follow up with Ana",
    kind: "opened",
    matterId,
    origin: "ask",
    people: [],
    primary: { at: clock().toISOString(), ref: "msg:whatsapp|w16" },
    projects: [],
  });
  const id = register(ctx.agentService, {
    brief: "Test brief: follow up with Ana",
    matter: matterId,
    runtime: "fake",
  });
  await wakeDue(ctx.agentService);
  await setAssignmentWakeConditions(
    ctx.agentService,
    on(ctx.agentService, id),
    {
      events: [],
      reason: "Ana's reply",
      until: ahead(HOUR),
    }
  );
  await ctx.end(id);
  return {
    firstTitle: ctx.fake.said.at(-1)?.title,
    id,
    old: agentOf(ctx.agentService.db, id),
  };
};

const wakeW16AfterSessionGone = async (
  ctx: ReturnType<typeof setup>,
  id: string,
  old: ReturnType<typeof agentOf>
): Promise<{
  now: ReturnType<typeof agentOf>;
  sessions: unknown[];
}> => {
  const { agentService, dir, fake } = ctx;
  fake.sessions.delete(old?.session ?? "");
  replaceMatterWorkNotes(
    agentService,
    on(agentService, id),
    "Test notes: Ana may answer Friday"
  );
  seeding(agentService.db).run("update agent set name = 'Ana' where id = ?", [
    id,
  ]);
  advance(HOUR);
  const { wakes } = await lookForMatterWaits(clock(), {
    channels: [],
    cursorFile: join(dir, "matter-waits.json"),
    sources: [],
  });
  routeMatterWakes(agentService, wakes);
  await wakeDue(agentService);
  return {
    now: agentOf(agentService.db, id),
    sessions: agentService.db
      .query(
        "select link, why_ended from session where agent_id = ? order by rowid"
      )
      .all(id),
  };
};

test("W16: a wake into a session that is gone starts a fresh one from the packet; the old link stays", async () => {
  const ctx = setup();
  await rm(MATTER_LOG, { force: true });
  try {
    const { firstTitle, id, old } = await seedW16WaitingAgent(
      ctx,
      "matter_000000001616"
    );
    const { now, sessions } = await wakeW16AfterSessionGone(ctx, id, old);
    expect(firstTitle).toMatch(/^Follow up with Ana · since \d+ \w+$/u);
    expect(now?.session === old?.session).toBe(false);
    expect(ctx.fake.said.at(-1)?.message).toContain("Ana may answer Friday");
    expect(ctx.fake.said.at(-1)?.rules).toContain("Test brief");
    expect(ctx.fake.said.at(-1)?.title).toMatch(
      /^Ana · Follow up with Ana · since \d+ \w+$/u
    );
    expect(sessions).toEqual([
      { link: old?.link, why_ended: "fresh" },
      { link: now?.link, why_ended: null },
    ]);
  } finally {
    await rm(MATTER_LOG, { force: true });
  }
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
  const asked = await submitOwnerRequest("agent_service", {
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

// Regression (#2552): resuming a stopped agent replays missed messages since `stopped_at` (bounded, once)
// that were skipped while the shared `MESSAGE_RECEIVED` cursor advanced for other active agents.
test("stopped-agent-resume-catches-up-messages: a resumed agent receives messages matching its wait that arrived while stopped", async () => {
  const t = setup();
  const stoppedId = await t.waiting(DAY);
  const activeId = await t.waiting(DAY);
  const stoppedAsg = asgOf(t.agentService, stoppedId);
  const readPeople = readPeopleOnce();

  // Baseline poll establishes the shared MESSAGE_RECEIVED cursor.
  await pollMessages(t.agentService, readPeople);
  advance(MIN);

  // Stop the first agent; the second stays active.
  stopAgent(t.agentService.db, stoppedId, clock().toISOString());
  advance(MIN);

  // A message matching the stopped agent's wait arrives while it is stopped; the active agent's poll advances the shared cursor.
  const missedId = t.write("Test Ana");
  await pollMessages(t.agentService, readPeople);
  expect(
    queuedEvents(t.agentService.db, stoppedAsg).map((e) => e.event_id)
  ).toEqual([]);

  // Resume the stopped agent: the next poll replays missed messages since stopped_at once.
  advance(MIN);
  resumeAgent(t.agentService.db, stoppedId, "resumed");
  await pollMessages(t.agentService, readPeople);
  expect(
    queuedEvents(t.agentService.db, stoppedAsg)
      .filter((e) => e.name === MESSAGE_RECEIVED)
      .map((e) => e.event_id)
  ).toEqual([missedId]);

  // A subsequent poll does not re-queue or duplicate the replayed message.
  await pollMessages(t.agentService, readPeople);
  expect(
    queuedEvents(t.agentService.db, stoppedAsg)
      .filter((e) => e.name === MESSAGE_RECEIVED)
      .map((e) => e.event_id)
  ).toEqual([missedId]);
  expect(agentOf(t.agentService.db, activeId)?.status).toBe("active");
});

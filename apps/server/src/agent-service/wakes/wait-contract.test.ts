import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  agentOf,
  agentWaitOf,
  currentAssignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { takeOwned } from "../../core/lock";
import { DECISION_ANSWERED, DECISION_LAPSED } from "../../events/events";
import { flagsOf } from "../../host/agents/agents-now";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { requestDecision } from "../../memory/owner-requests/submit-owner-request";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { LOCK } from "../../memory/store/memory-lock";
import { endLostTurns } from "../agent-turns/recover-agent-turns";
import {
  endAssignment,
  register,
  setWait,
  writeNotes,
} from "../assignments/assignment-writes";
import { pollAnswers } from "../owner-requests/answer-poll";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  ANA,
  advance,
  ahead,
  asgOf,
  flush,
  on,
  seeding,
  setup,
} from "../test-support/test-desk";
import { pollMessages, readPeopleOnce } from "./agent-service-polls";
import { wakeDue } from "./wake-due";

// The wait contract's cases (the desk spec, section 6, W1 to W20): a fake runtime, the clock faked, made-up agents and
// chats. The test plays each agent: its door calls (`setWait`, `finish_assignment`) and its turn's end (`settleAgentTurn`).

test("W1: the store refuses an open assignment with no deadline", () => {
  const { desk } = setup();
  expect(() =>
    seeding(desk.db).run(
      "insert into assignment (id, agent_id, opened_at, opened_by, notes_path) values ('asg_x', 'agt_x', ?, 'owner', '/x')",
      [clock().toISOString()]
    )
  ).toThrow();
});

test("W2: a wait under 5 minutes or over 7 days is refused, and the old wait stands", async () => {
  const { desk, waiting } = setup();
  const id = await waiting();
  const before = currentAssignmentOf(desk.db, id)?.wait_until;
  const refused = await Promise.all(
    [ahead(2 * MIN), ahead(8 * DAY)].map((until) =>
      setWait(desk, on(desk, id), { events: [], reason: "r", until })
    )
  );
  for (const r of refused) {
    expect(r).toHaveProperty("error");
  }
  // A filter on someone Life doesn't know would never match: refused, as the connector's poll refuses it.
  expect(
    await setWait(desk, on(desk, id), {
      events: [{ from_me: false, person: "Nobody Madeup" }],
      reason: "r",
      until: ahead(HOUR),
    })
  ).toEqual({ error: "No one goes by Nobody Madeup" });
  // A part of a name resolves no one: the refusal says who it could be (her whole name resolves: events.test.ts).
  expect(
    await setWait(desk, on(desk, id), {
      events: [{ from_me: false, person: "Ana" }],
      reason: "r",
      until: ahead(HOUR),
    })
  ).toEqual({ error: "No one goes by Ana; near it: Test Ana (test-ana)" });
  expect(currentAssignmentOf(desk.db, id)?.wait_until).toBe(before);
});

test("W3: after set_assignment_wake_conditions, no turn before the deadline, one right after", async () => {
  const { desk, turns, waiting } = setup();
  const id = await waiting(HOUR);
  expect(openTurn(desk.db, id)).toBeNull();
  advance(HOUR - MIN);
  await wakeDue(desk);
  expect(turns(id)).toHaveLength(1);
  advance(MIN + 5000);
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: null });
});

test("W4: a turn ending with no set_assignment_wake_conditions is reminded once; set then, no default wait", async () => {
  const { desk, end, fake, turns } = setup();
  const id = register(desk, { brief: "b", folder: "/", runtime: "fake" });
  await wakeDue(desk);
  await end(id);
  expect(fake.said.at(-1)?.message).toContain("set_assignment_wake_conditions");
  await setWait(desk, on(desk, id), {
    events: [],
    reason: "r",
    until: ahead(HOUR),
  });
  await end(id);
  expect(turns(id)).toEqual([{ cause: "deadline", outcome: "waited" }]);
  expect(currentAssignmentOf(desk.db, id)?.wait_is_default).toBe(0);
});

test("W5: the reminded turn ending with nothing gets the default wait: old filters, 24 h, flagged", async () => {
  const { desk, end, turns, waiting } = setup();
  const id = await waiting();
  advance(HOUR);
  await wakeDue(desk);
  await end(id);
  await end(id);
  const a = currentAssignmentOf(desk.db, id);
  expect(turns(id).at(-1)?.outcome).toBe("default_wait");
  expect(a?.wait_until).toBe(ahead(DAY));
  expect(JSON.parse(a?.wait_events ?? "")).toEqual([ANA]);
  const g = agentOf(desk.db, id);
  expect(
    a && g && flagsOf(agentWaitOf(g, a), null, 0, clock().getTime()).defaultWait
  ).toBe(true);
});

test("W6: a failure mid-turn leaves its events queued and retries at 5 minutes", async () => {
  const { desk, end, eventRow, queue, turns, waiting } = setup();
  const id = await waiting();
  queue(id, "e1");
  advance(10 * MIN);
  await wakeDue(desk);
  await end(id, true);
  expect(turns(id).at(-1)?.outcome).toBe("failed");
  expect(eventRow(id, "e1")?.consumed_at).toBeNull();
  advance(4 * MIN);
  await wakeDue(desk);
  expect(turns(id)).toHaveLength(2);
  advance(MIN);
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "retry", outcome: null });
});

test("W7: a matching message wakes a waiting agent once its last turn is 10 minutes old; others don't", async () => {
  const { desk, turns, waiting, write } = setup();
  const id = await waiting(DAY);
  await pollMessages(desk, readPeopleOnce());
  write("Test Bruno");
  advance(3 * MIN);
  write();
  await pollMessages(desk, readPeopleOnce());
  await wakeDue(desk);
  expect(turns(id)).toHaveLength(1);
  advance(7 * MIN + 30_000);
  await pollMessages(desk, readPeopleOnce());
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "event", outcome: null });
  expect(desk.db.query("select event_id from event").all()).toEqual([
    { event_id: "whatsapp:m2" },
  ]);
});

test("W8: an event during a turn waits in the queue; a turn starts after the first ends", async () => {
  const { desk, end, eventRow, turns, waiting, write } = setup();
  const id = await waiting();
  await pollMessages(desk, readPeopleOnce());
  advance(HOUR);
  await wakeDue(desk);
  const m = write();
  await pollMessages(desk, readPeopleOnce());
  await setWait(desk, on(desk, id), {
    events: [ANA],
    reason: "r",
    until: ahead(DAY),
  });
  await end(id);
  expect(eventRow(id, m)).toEqual({
    consumed_at: null,
    dropped_at: null,
    handed: 0,
  });
  advance(10 * MIN);
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "event", outcome: null });
  expect(eventRow(id, m)?.handed).toBe(1);
});

test("W9: an event read twice is one row, handed once", async () => {
  const { desk, eventRow, turns, waiting, write } = setup();
  const id = await waiting();
  await pollMessages(desk, readPeopleOnce());
  const start = desk.db.query("select value from cursor").get();
  const m = write();
  await pollMessages(desk, readPeopleOnce());
  seeding(desk.db).run("update cursor set value = ?", [
    (start as { value: string }).value,
  ]);
  await pollMessages(desk, readPeopleOnce());
  expect(desk.db.query("select count(*) as n from event").get()).toEqual({
    n: 1,
  });
  advance(10 * MIN);
  await wakeDue(desk);
  expect(turns(id)).toHaveLength(2);
  expect(eventRow(id, m)?.handed).toBe(1);
});

test("W10: killed before the transaction commits, the next poll reads the same events", async () => {
  const { desk, path, waiting, write } = setup();
  await waiting();
  await pollMessages(desk, readPeopleOnce());
  const m = write();
  seeding(desk.db).run(
    "create trigger test_killed before insert on cursor begin select raise(abort, 'test: killed'); end"
  );
  await expect(pollMessages(desk, readPeopleOnce())).rejects.toThrow();
  expect(desk.db.query("select count(*) as n from event").get()).toEqual({
    n: 0,
  });
  const again = { ...desk, db: openAgentServiceStore(path) };
  seeding(again.db).run("drop trigger test_killed");
  await pollMessages(again, readPeopleOnce());
  expect(again.db.query("select event_id from event").all()).toEqual([
    { event_id: m },
  ]);
});

test("W12: a 9-hour jump over 5 deadlines runs all 5, 3 at a time, oldest first", async () => {
  const { desk, end, waiting } = setup();
  const ids: string[] = [];
  for (const hours of [5, 2, 4, 1, 3]) {
    // biome-ignore lint/performance/noAwaitInLoops: agents registered in order
    ids.push(await waiting(hours * HOUR));
  }
  advance(9 * HOUR);
  const running = () => ids.filter((id) => openTurn(desk.db, id));
  await wakeDue(desk);
  expect(running()).toEqual(ids.filter((_, i) => [1, 3, 4].includes(i)));
  for (const id of running()) {
    // biome-ignore lint/performance/noAwaitInLoops: one turn's end at a time
    await setWait(desk, on(desk, id), {
      events: [],
      reason: "r",
      until: ahead(DAY),
    });
    await end(id);
  }
  await wakeDue(desk);
  expect(running()).toEqual(ids.filter((_, i) => [0, 2].includes(i)));
});

test("W13: on restart, a running turn its runtime doesn't know failed, and is retried", async () => {
  const { desk, fake, path, turns, waiting } = setup();
  const id = await waiting();
  advance(HOUR);
  await wakeDue(desk);
  fake.sessions.clear();
  // The helper started again: its own store handle, no run watched.
  const again: AgentService = { ...desk, db: openAgentServiceStore(path) };
  await endLostTurns(again);
  expect(turns(id).at(-1)?.outcome).toBe("failed");
  advance(5 * MIN);
  await wakeDue(again);
  expect(turns(id).at(-1)).toEqual({ cause: "retry", outcome: null });
  expect(fake.sessions.size).toBe(1);
});

test("W14: his answer starts a turn at once, ahead of older deadlines, with no 10-minute gap; a lapse too", async () => {
  const { desk, queue, turns, waiting } = setup();
  const others = [await waiting(), await waiting(), await waiting()];
  const id = await waiting(DAY);
  const lapsed = await waiting(DAY);
  advance(2 * HOUR);
  queue(id, "dec_1.answered", DECISION_ANSWERED);
  queue(lapsed, "dec_2.lapsed", DECISION_LAPSED);
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(turns(lapsed).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(others.filter((o) => openTurn(desk.db, o))).toHaveLength(1);
});

test("his answer, read from his decisions, is queued for the agent that asked it and wakes it", async () => {
  const { desk, turns, waiting } = setup();
  const id = await waiting(DAY);
  const other = await waiting(DAY);
  pollAnswers(desk);
  const { id: dec } = await requestDecision("desk", {
    agent: id,
    context: "A made-up reason to ask.",
    deadline: ahead(DAY),
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    question: "Test: book the made-up table?",
    title: "a test",
  });
  advance(1000);
  await answerSubmittedRequest(dec, ["yes"]);
  advance(1000);
  pollAnswers(desk);
  pollAnswers(desk);
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(turns(other)).toHaveLength(1);
  expect(
    desk.db
      .query("select event_id, name from event where assignment_id = ?")
      .all(asgOf(desk, id))
  ).toEqual([{ event_id: `${dec}.answered`, name: DECISION_ANSWERED }]);
  // Its deadline passing unanswered is a lapse, queued the same way.
  const { id: lapsing } = await requestDecision("desk", {
    agent: other,
    context: "A made-up reason to ask.",
    deadline: ahead(2 * HOUR),
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    question: "Test: order the made-up flour?",
    title: "a test",
  });
  advance(2 * HOUR + 1000);
  pollAnswers(desk);
  expect(
    desk.db
      .query("select event_id, name from event where assignment_id = ?")
      .all(asgOf(desk, other))
  ).toEqual([{ event_id: `${lapsing}.lapsed`, name: DECISION_LAPSED }]);
});

test("W15: while he runs the session himself, the agent waits; its old wait still fires after", async () => {
  const { desk, fake, turns, waiting } = setup();
  const id = await waiting(HOUR);
  const s = fake.sessions.get(agentOf(desk.db, id)?.session ?? "");
  if (s) {
    s.running = true;
  }
  advance(HOUR + MIN);
  await wakeDue(desk);
  expect(turns(id)).toHaveLength(1);
  if (s) {
    s.running = false;
  }
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: null });
});

test("a run's end ends its turn, once: the lost-turn check leaves a healthy watched run alone", async () => {
  const { desk, fake, turns, waiting } = setup();
  const id = await waiting();
  advance(HOUR);
  await wakeDue(desk);
  const ref = agentOf(desk.db, id)?.session ?? "";
  await setWait(desk, on(desk, id), {
    events: [],
    reason: "r",
    until: ahead(HOUR),
  });
  await endLostTurns(desk);
  expect(openTurn(desk.db, id)).not.toBeNull();
  fake.exit(ref);
  await flush();
  expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: "waited" });
});

test("W16: a wake into a session that is gone starts a fresh one from the packet; the old link stays", async () => {
  const { desk, fake, waiting } = setup();
  const id = await waiting();
  const old = agentOf(desk.db, id);
  expect(fake.said.at(-1)?.title).toBe("Agent: Test brief: follow up with Ana");
  fake.sessions.delete(old?.session ?? "");
  writeNotes(desk, on(desk, id), "Test notes: Ana may answer Friday");
  seeding(desk.db).run("update agent set name = 'Ana' where id = ?", [id]);
  advance(HOUR);
  await wakeDue(desk);
  const now = agentOf(desk.db, id);
  expect(now?.session).not.toBe(old?.session);
  expect(fake.said.at(-1)?.rules).toContain("Test brief");
  expect(fake.said.at(-1)?.message).toContain("Ana may answer Friday");
  // A session's title is "Agent: " and the name he gave it, else its brief's first line (the first session's, above).
  expect(fake.said.at(-1)?.title).toBe("Agent: Ana");
  expect(
    desk.db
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
  const { desk, fake, waiting } = setup();
  const id = await waiting();
  advance(HOUR);
  await wakeDue(desk);
  advance(61 * MIN);
  await wakeDue(desk);
  const open = openTurn(desk.db, id);
  expect(flagsOf(null, open, 0, clock().getTime()).silent).toBe(true);
  expect(open).not.toBeNull();
  expect(fake.sessions.get(agentOf(desk.db, id)?.session ?? "")?.running).toBe(
    true
  );
});

test("W18: wakes run while the night holds the memory lock", async () => {
  const { desk, turns, waiting } = setup();
  const id = await waiting();
  expect(takeOwned(LOCK, "nightly")).not.toBeNull();
  try {
    advance(HOUR);
    await wakeDue(desk);
    expect(turns(id).at(-1)).toEqual({ cause: "deadline", outcome: null });
  } finally {
    rmSync(LOCK, { force: true });
  }
});

test("W20: finish_assignment ends the agent and withdraws its open decision", async () => {
  const { desk, end, fake, turns, waiting } = setup();
  const id = await waiting();
  const asked = await requestDecision("desk", {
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
  fake.sessions.delete(agentOf(desk.db, id)?.session ?? "");
  advance(HOUR);
  await wakeDue(desk);
  expect(fake.said.at(-1)?.message).toContain(asked.id);
  await endAssignment(desk, on(desk, id), "done");
  await end(id);
  expect(agentOf(desk.db, id)?.status).toBe("ended");
  expect(agentQuestionsNow().find((d) => d.id === asked.id)?.state).toBe(
    "withdrawn"
  );
  expect(turns(id).at(-1)?.outcome).toBe("finished");
  advance(DAY);
  await wakeDue(desk);
  expect(turns(id)).toHaveLength(2);
});

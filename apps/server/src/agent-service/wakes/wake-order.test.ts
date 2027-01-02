import { afterEach, expect, test as it, setSystemTime, spyOn } from "bun:test";
import { tmpdir } from "node:os";

import { agentOf } from "../../agent-service-reads/agent-service-read";
import { DAY, HOUR, MIN } from "../../core/clock";
import { readSettings, SETTINGS, writeSettings } from "../../core/settings";
import { DRAFT_CONTESTED, OWNER_REQUEST_ANSWERED } from "../../events/events";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { register } from "../assignments/assignment-writes";
import { pollAnswers } from "../owner-requests/answer-poll";
import { moveAssignment } from "../store/assignment-store-writes";
import {
  advance,
  ahead,
  on,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { pastMonthDelayOf, wakeDue } from "./wake-due";

// Which turn starts, and for whom (one due rule, `dueOf`): his answer first, only for the agent holding the assignment
// now, never lost while its agent is stopped (decision 78's plan, rules 2 and 9). Made up.

afterEach(() => {
  setSystemTime();
});

it("an assignment moved to another agent while a wake was launching gets no turn of its old holder", async () => {
  const { agentService, fake, turns, waiting } = setup();
  const first = await waiting();
  const second = await waiting();
  advance(HOUR + MIN);
  fake.duringSend = () => {
    moveAssignment(agentService.db, on(agentService, second).id, first);
    fake.duringSend = undefined;
    return Promise.resolve();
  };
  await wakeDue(agentService);
  expect(turns(second)).toHaveLength(1);
});

it("his answer starts ahead of three new agents' first turns", async () => {
  const { agentService, queue, turns, waiting } = setup();
  const id = await waiting(DAY);
  advance(2 * HOUR);
  const fresh = [1, 2, 3].map((i) =>
    register(agentService, {
      brief: `Test brief: new start ${i}`,
      folder: tmpdir(),
      runtime: "fake",
    })
  );
  // The answer is newer than the three first turns it must beat.
  advance(MIN);
  queue(id, "dec_3.answered", OWNER_REQUEST_ANSWERED);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(fresh.filter((f) => turns(f).length > 0)).toHaveLength(2);
});

it("his answer starts ahead of three older contests, which wait for the next tick", async () => {
  const { agentService, queue, turns, waiting } = setup();
  const contested = [
    await waiting(DAY),
    await waiting(DAY),
    await waiting(DAY),
  ];
  const id = await waiting(DAY);
  advance(2 * HOUR);
  for (const [i, c] of contested.entries()) {
    queue(c, `dec_c${i}.${DRAFT_CONTESTED}`, DRAFT_CONTESTED);
  }
  advance(MIN);
  queue(id, "dec_4.answered", OWNER_REQUEST_ANSWERED);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(contested.filter((c) => turns(c).length > 1)).toHaveLength(2);
});

it("his answer while the T3 session already has an active turn starts no second run on it: it stays queued and runs once the session is idle", async () => {
  const { agentService, fake, queue, turns, waiting } = setup();
  const id = await waiting(DAY);
  const session = fake.sessions.get(
    agentOf(agentService.db, id)?.session ?? ""
  );
  if (session) {
    session.running = true;
  }
  advance(MIN);
  queue(id, "dec_5.answered", OWNER_REQUEST_ANSWERED);
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(1);
  // Another run becomes active on the T3 session between the tick's read and the send (`SessionLive`): the turn rolls back, nothing failed or closed.
  spyOn(fake.runtime, "state").mockResolvedValueOnce("idle");
  await wakeDue(agentService);
  expect(turns(id)).toHaveLength(1);
  expect(on(agentService, id).closed_at).toBeNull();
  if (session) {
    session.running = false;
  }
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
});

it("his answer while its agent is stopped is queued once, and wakes it when he resumes it", async () => {
  const { agentService, turns, waiting } = setup();
  const id = await waiting(DAY);
  await pollAnswers(agentService);
  const { id: dec } = await submitOwnerRequest("agent_service", {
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
  seeding(agentService.db).run(
    "update agent set status = 'stopped' where id = ?",
    [id]
  );
  advance(1000);
  await answerSubmittedRequest(dec, ["yes"]);
  advance(1000);
  await pollAnswers(agentService);
  await pollAnswers(agentService);
  seeding(agentService.db).run(
    "update agent set status = 'active' where id = ?",
    [id]
  );
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(
    agentService.db
      .query<{ n: number }, []>(
        `select count(*) as n from event where name = '${OWNER_REQUEST_ANSWERED}'`
      )
      .get()?.n
  ).toBe(1);
});

it("past the month's amount, background wakes come his pastMonthWakeDelayMinutes later; before it, none", () => {
  const before = readSettings();
  try {
    expect(pastMonthDelayOf(false)).toBe(0);
    expect(pastMonthDelayOf(true)).toBe(HOUR);
    writeSettings(SETTINGS, {
      ...before,
      preferences: { pastMonthWakeDelayMinutes: 15 },
    });
    expect(pastMonthDelayOf(true)).toBe(15 * MIN);
  } finally {
    writeSettings(SETTINGS, before);
  }
});

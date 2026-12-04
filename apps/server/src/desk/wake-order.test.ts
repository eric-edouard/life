import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { tmpdir } from "node:os";
import { DAY, HOUR, MIN } from "../core/clock";
import { agentOf } from "../host/desk-read";
import {
  ASK_SPOKEN,
  DECISION_ANSWERED,
  DRAFT_CONTESTED,
  MESSAGE_RECEIVED,
} from "../host/events";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as ownerState from "../host/owner-state";
import { answerDecision, requestDecision } from "../memory/decisions";
import { register } from "./agent-actions";
import { pollAnswers, wakeDue } from "./desk-clock";
import { moveAssignment } from "./desk-store";
import { advance, ahead, on, setup } from "./test-desk";

// Which turn starts, and for whom (one due rule, `dueOf`): his answer first, only for the agent holding the assignment
// now, never lost while its agent is stopped (decision 78's plan, rules 2 and 9). Made up.

afterEach(() => {
  setSystemTime();
});

test("an assignment moved to another agent while a wake was launching gets no turn of its old holder", async () => {
  const { desk, fake, turns, waiting } = setup();
  const first = await waiting();
  const second = await waiting();
  advance(HOUR + MIN);
  fake.duringSend = () => {
    moveAssignment(desk.db, on(desk, second).id, first, []);
    fake.duringSend = undefined;
    return Promise.resolve();
  };
  await wakeDue(desk);
  expect(turns(second)).toHaveLength(1);
});

test("his answer starts ahead of three new agents' first turns", async () => {
  const { desk, queue, turns, waiting } = setup();
  const id = await waiting(DAY);
  advance(2 * HOUR);
  const fresh = [1, 2, 3].map((i) =>
    register(desk, {
      brief: `Test brief: new start ${i}`,
      folder: tmpdir(),
      runtime: "fake",
    })
  );
  // The answer is newer than the three first turns it must beat.
  advance(MIN);
  queue(id, "dec_3.answered", DECISION_ANSWERED);
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(fresh.filter((f) => turns(f).length > 0)).toHaveLength(2);
});

test("his answer starts ahead of three older contests, which wait for the next tick", async () => {
  const { desk, queue, turns, waiting } = setup();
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
  queue(id, "dec_4.answered", DECISION_ANSWERED);
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(contested.filter((c) => turns(c).length > 1)).toHaveLength(2);
});

test("his answer while the session runs elsewhere (his app) starts no second process on it: it stays queued and runs once the session is idle", async () => {
  const { desk, fake, queue, turns, waiting } = setup();
  const id = await waiting(DAY);
  const session = fake.sessions.get(agentOf(desk.db, id)?.session ?? "");
  if (session) {
    session.running = true;
  }
  advance(MIN);
  queue(id, "dec_5.answered", DECISION_ANSWERED);
  await wakeDue(desk);
  expect(turns(id)).toHaveLength(1);
  // His app takes the session between the tick's read and the send: the turn goes, nothing failed or closed.
  spyOn(fake.runtime, "state").mockResolvedValueOnce("idle");
  await wakeDue(desk);
  expect(turns(id)).toHaveLength(1);
  expect(on(desk, id).closed_at).toBeNull();
  if (session) {
    session.running = false;
  }
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
});

test("his answer while its agent is stopped is queued once, and wakes it when he resumes it", async () => {
  const { desk, turns, waiting } = setup();
  const id = await waiting(DAY);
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
  desk.db.run("update agent set status = 'stopped' where id = ?", [id]);
  advance(1000);
  await answerDecision(dec, ["yes"]);
  advance(1000);
  pollAnswers(desk);
  pollAnswers(desk);
  desk.db.run("update agent set status = 'active' where id = ?", [id]);
  await wakeDue(desk);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(
    desk.db
      .query<{ n: number }, []>(
        `select count(*) as n from event where name = '${DECISION_ANSWERED}'`
      )
      .get()?.n
  ).toBe(1);
});

test("an agent's own scheduled wake waits out a bad moment; his answer does not", async () => {
  const { desk, queue, turns, waiting } = setup();
  const own = await waiting(HOUR);
  const answered = await waiting(DAY);
  advance(HOUR + MIN);
  queue(answered, "dec_6.answered", DECISION_ANSWERED);
  const bad = spyOn(ownerState, "ownerMomentNow").mockResolvedValue({
    badUntil: Date.now() + HOUR,
    line: "a Focus is on",
  });
  try {
    await wakeDue(desk);
  } finally {
    bad.mockRestore();
  }
  expect(turns(answered).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(turns(own)).toHaveLength(1);
  await wakeDue(desk);
  expect(turns(own).at(-1)).toEqual({ cause: "deadline", outcome: null });
});

test("an arriving event's wake inside a meeting waits and runs once it ends; his spoken ask does not wait", async () => {
  const { desk, queue, turns, waiting } = setup();
  const arrived = await waiting(DAY);
  const asked = await waiting(DAY);
  queue(arrived, "msg_1", MESSAGE_RECEIVED);
  queue(asked, "ask_1", ASK_SPOKEN);
  advance(HOUR);
  const meeting = spyOn(ownerState, "ownerMomentNow").mockResolvedValue({
    badUntil: Date.now() + HOUR,
    line: "in a calendar event",
  });
  try {
    await wakeDue(desk);
  } finally {
    meeting.mockRestore();
  }
  expect(turns(asked).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(turns(arrived)).toHaveLength(1);
  await wakeDue(desk);
  expect(turns(arrived).at(-1)).toEqual({ cause: "event", outcome: null });
});

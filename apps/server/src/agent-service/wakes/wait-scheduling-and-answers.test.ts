import { expect, test } from "bun:test";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import { DAY, HOUR, MIN } from "../../core/clock";
import {
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_LAPSED,
} from "../../events/events";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { inOwnerRequestsTurn } from "../../memory/owner-requests/owner-requests-lock";
import { endLostTurns } from "../agent-turns/recover-agent-turns";
import { setAssignmentWakeConditions } from "../assignments/assignment-writes";
import { pollAnswers } from "../owner-requests/answer-poll";
import type { AgentService } from "../store/agent-service-writes";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  advance,
  ahead,
  asgOf,
  on,
  setup,
} from "../test-support/test-agent-service";
import { wakeDue } from "./wake-due";

test("W12: a 9-hour jump over 5 deadlines runs all 5, 3 at a time, oldest first", async () => {
  const { agentService, end, waiting } = setup();
  const ids: string[] = [];
  for (const hours of [5, 2, 4, 1, 3]) {
    ids.push(await waiting(hours * HOUR));
  }
  advance(9 * HOUR);
  const running = () => ids.filter((id) => openTurn(agentService.db, id));
  await wakeDue(agentService);
  expect(running()).toEqual(ids.filter((_, i) => [1, 3, 4].includes(i)));
  for (const id of running()) {
    await setAssignmentWakeConditions(agentService, on(agentService, id), {
      events: [],
      reason: "r",
      until: ahead(DAY),
    });
    await end(id);
  }
  await wakeDue(agentService);
  expect(running()).toEqual(ids.filter((_, i) => [0, 2].includes(i)));
});

test("W13: on restart, a running turn its runtime doesn't know failed, and is retried", async () => {
  const { agentService, fake, path, turns, waiting } = setup();
  const id = await waiting();
  advance(HOUR);
  await wakeDue(agentService);
  fake.sessions.clear();
  // The helper started again: its own store handle, no run watched.
  const again: AgentService = {
    ...agentService,
    db: openAgentServiceStore(path),
  };
  await endLostTurns(again);
  expect(turns(id).at(-1)?.outcome).toBe("failed");
  advance(5 * MIN);
  await wakeDue(again);
  expect(turns(id).at(-1)).toEqual({ cause: "retry", outcome: null });
  expect(fake.sessions.size).toBe(1);
});

test("W14: his answer starts a turn at once, ahead of older deadlines, with no 10-minute gap; a lapse too", async () => {
  const { agentService, queue, turns, waiting } = setup();
  const others = [await waiting(), await waiting(), await waiting()];
  const id = await waiting(DAY);
  const lapsed = await waiting(DAY);
  advance(2 * HOUR);
  queue(id, "dec_1.answered", OWNER_REQUEST_ANSWERED);
  queue(lapsed, "dec_2.lapsed", OWNER_REQUEST_LAPSED);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(turns(lapsed).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(others.filter((o) => openTurn(agentService.db, o))).toHaveLength(1);
});

test("his answer, read from the request log, is queued for the agent that asked it and wakes it", async () => {
  const { agentService, turns, waiting } = setup();
  const id = await waiting(DAY);
  const other = await waiting(DAY);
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
  advance(1000);
  await answerSubmittedRequest(dec, ["yes"]);
  advance(1000);
  await pollAnswers(agentService);
  await pollAnswers(agentService);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(turns(other)).toHaveLength(1);
  expect(
    agentService.db
      .query("select event_id, name from event where assignment_id = ?")
      .all(asgOf(agentService, id))
  ).toEqual([{ event_id: `${dec}.answered`, name: OWNER_REQUEST_ANSWERED }]);
  // Its deadline passing unanswered is a lapse, queued the same way.
  const { id: lapsing } = await submitOwnerRequest("agent_service", {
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
  await pollAnswers(agentService);
  expect(
    agentService.db
      .query("select event_id, name from event where assignment_id = ?")
      .all(asgOf(agentService, other))
  ).toEqual([{ event_id: `${lapsing}.lapsed`, name: OWNER_REQUEST_LAPSED }]);
});

test("an answer waiting on the owner-requests lock stamps after the lock is acquired and is never missed behind a poll cursor", async () => {
  const { agentService, waiting } = setup();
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
    question: "Test: lock-wait answer delivery?",
    title: "a test",
  });
  advance(1000);

  let releaseLock!: () => void;
  const lockReleased = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  let lockHeld!: () => void;
  const lockAcquired = new Promise<void>((resolve) => {
    lockHeld = resolve;
  });

  // Hold the owner-requests lock while the owner answers and a poll queues behind it.
  const holder = inOwnerRequestsTurn(async () => {
    lockHeld();
    await lockReleased;
  });
  await lockAcquired;

  const answering = answerSubmittedRequest(dec, ["yes"]);
  const polling = pollAnswers(agentService);

  // Clock advances while both wait on the lock.
  advance(2000);
  const afterWaitIso = ahead(0);
  releaseLock();

  const [answeredLine] = await answering;
  await holder;
  await polling;

  // Answer stamped at the post-wait clock inside the turn, not the pre-wait clock.
  expect(answeredLine).toMatchObject({ at: afterWaitIso });
  // A subsequent poll (or the queued one) delivers the answer; never lost behind the cursor.
  advance(1000);
  await pollAnswers(agentService);
  expect(
    agentService.db
      .query("select event_id, name from event where assignment_id = ?")
      .all(asgOf(agentService, id))
  ).toEqual([{ event_id: `${dec}.answered`, name: OWNER_REQUEST_ANSWERED }]);
});

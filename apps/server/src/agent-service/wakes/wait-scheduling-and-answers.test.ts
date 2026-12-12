import { expect, test } from "bun:test";
import { openTurn } from "../../agent-service-reads/agent-service-read";
import { DAY, HOUR, MIN } from "../../core/clock";
import { DECISION_ANSWERED, DECISION_LAPSED } from "../../events/events";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { endLostTurns } from "../agent-turns/recover-agent-turns";
import { setWait } from "../assignments/assignment-writes";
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
    // biome-ignore lint/performance/noAwaitInLoops: agents registered in order
    ids.push(await waiting(hours * HOUR));
  }
  advance(9 * HOUR);
  const running = () => ids.filter((id) => openTurn(agentService.db, id));
  await wakeDue(agentService);
  expect(running()).toEqual(ids.filter((_, i) => [1, 3, 4].includes(i)));
  for (const id of running()) {
    // biome-ignore lint/performance/noAwaitInLoops: one turn's end at a time
    await setWait(agentService, on(agentService, id), {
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
  queue(id, "dec_1.answered", DECISION_ANSWERED);
  queue(lapsed, "dec_2.lapsed", DECISION_LAPSED);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(turns(lapsed).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(others.filter((o) => openTurn(agentService.db, o))).toHaveLength(1);
});

test("his answer, read from his decisions, is queued for the agent that asked it and wakes it", async () => {
  const { agentService, turns, waiting } = setup();
  const id = await waiting(DAY);
  const other = await waiting(DAY);
  pollAnswers(agentService);
  const { id: dec } = await submitOwnerRequest("desk", {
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
  pollAnswers(agentService);
  pollAnswers(agentService);
  await wakeDue(agentService);
  expect(turns(id).at(-1)).toEqual({ cause: "answer", outcome: null });
  expect(turns(other)).toHaveLength(1);
  expect(
    agentService.db
      .query("select event_id, name from event where assignment_id = ?")
      .all(asgOf(agentService, id))
  ).toEqual([{ event_id: `${dec}.answered`, name: DECISION_ANSWERED }]);
  // Its deadline passing unanswered is a lapse, queued the same way.
  const { id: lapsing } = await submitOwnerRequest("desk", {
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
  pollAnswers(agentService);
  expect(
    agentService.db
      .query("select event_id, name from event where assignment_id = ?")
      .all(asgOf(agentService, other))
  ).toEqual([{ event_id: `${lapsing}.lapsed`, name: DECISION_LAPSED }]);
});

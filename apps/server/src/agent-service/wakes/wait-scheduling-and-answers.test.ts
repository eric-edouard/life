import { expect, spyOn, test } from "bun:test";

import { openTurn } from "../../agent-service-reads/agent-service-read";
import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { releasePath, takeOwned } from "../../core/lock";
import {
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_DRAFT_EDITED,
  OWNER_REQUEST_LAPSED,
  OWNER_REQUEST_REVISION_ASKED,
  ownerRequestCursorOf,
  pollOwnerRequests,
} from "../../events/events";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { editDraftByHand } from "../../memory/needs-owner/hand-edit";
import { askRevision } from "../../memory/needs-owner/owner-request-revision";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS_LOCK } from "../../memory/owner-requests/owner-requests-lock";
import * as submittedRequests from "../../memory/owner-requests/submitted-requests";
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

test("an answer still waiting for the cards' lock when a poll runs is heard at the next one", async () => {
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
    question: "Test: book the made-up table?",
    title: "a test",
  });
  advance(1000);
  // Another process's writer holds the turn while he answers, and a tick polls.
  const other = takeOwned(OWNER_REQUESTS_LOCK, "another writer");
  const answering = answerSubmittedRequest(dec, ["yes"]);
  advance(200);
  const polling = pollAnswers(agentService);
  releasePath(OWNER_REQUESTS_LOCK, other ?? undefined);
  await Promise.all([answering, polling]);
  advance(MIN);
  await pollAnswers(agentService);
  expect(
    agentService.db
      .query("select name from event where assignment_id = ?")
      .all(asgOf(agentService, id))
  ).toEqual([{ name: OWNER_REQUEST_ANSWERED }]);
});

test("pollAnswers stamps its cursor before reading cards so an answer written after the read is not lost", async () => {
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
    question: "Test: book the made-up table?",
    title: "a test",
  });
  advance(1000);
  const real = submittedRequests.agentQuestionsNow;
  const spy = spyOn(submittedRequests, "agentQuestionsNow").mockImplementation(
    (now) => {
      const read = real(now);
      advance(500);
      return read;
    }
  );
  try {
    await pollAnswers(agentService);
  } finally {
    spy.mockRestore();
  }
  // Recorded at the instant after `agentQuestionsNow` returned (before the old post-read cursor).
  advance(-250);
  await answerSubmittedRequest(dec, ["yes"]);
  advance(MIN);
  await pollAnswers(agentService);
  expect(
    agentService.db
      .query("select name from event where assignment_id = ?")
      .all(asgOf(agentService, id))
  ).toEqual([{ name: OWNER_REQUEST_ANSWERED }]);
});

test("a hand edit waiting for the cards' lock is stamped inside the turn so a poll cursor taken meanwhile does not skip it", async () => {
  const { id } = await submitOwnerRequest(
    "paired-agent",
    {
      context: "A made-up reason to ask.",
      deadline: ahead(DAY),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "Original words",
        to: "Made-up chat",
      },
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "skip", label: "Skip" },
      ],
      question: "Send this made-up draft?",
      title: "a draft",
    },
    clock(),
    (d) =>
      Promise.resolve({ ...d, chat: "123@s.whatsapp.net", to: "Made-up chat" })
  );
  advance(1000);
  const other = takeOwned(OWNER_REQUESTS_LOCK, "another writer");
  const editing = editDraftByHand(id, {
    bubbles: [{ i: 0, text: "Owner words" }],
  });
  advance(100);
  const cursor = ownerRequestCursorOf(clock());
  advance(100);
  releasePath(OWNER_REQUESTS_LOCK, other ?? undefined);
  await editing;
  advance(MIN);
  const polled = pollOwnerRequests(
    OWNER_REQUEST_DRAFT_EDITED,
    cursor,
    "paired-agent"
  );
  expect(polled.events.map((e) => e.data.id)).toEqual([id]);
});

test("a change request waiting for the cards' lock is stamped inside the turn so a poll cursor taken meanwhile does not skip it", async () => {
  const { id } = await submitOwnerRequest(
    "paired-agent",
    {
      context: "A made-up reason to ask.",
      deadline: ahead(DAY),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "Original words",
        to: "Other made-up chat",
      },
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "skip", label: "Skip" },
      ],
      question: "Send this made-up draft?",
      title: "a draft",
    },
    clock(),
    (d) =>
      Promise.resolve({
        ...d,
        chat: "456@s.whatsapp.net",
        to: "Other made-up chat",
      })
  );
  advance(1000);
  const other = takeOwned(OWNER_REQUESTS_LOCK, "another writer");
  const revising = askRevision(id, "Make it warmer");
  advance(100);
  const cursor = ownerRequestCursorOf(clock());
  advance(100);
  releasePath(OWNER_REQUESTS_LOCK, other ?? undefined);
  await revising;
  advance(MIN);
  const polled = pollOwnerRequests(
    OWNER_REQUEST_REVISION_ASKED,
    cursor,
    "paired-agent"
  );
  expect(polled.events.map((e) => e.data.id)).toEqual([id]);
});

import { expect, setSystemTime, test } from "bun:test";

import type { EventRow } from "../../agent-service-reads/agent-service-read";
import { endTurnsCutByRestart } from "../agent-turns/recover-agent-turns";
import { register } from "../assignments/assignment-writes";
import { nextWakeOf } from "../contracts/wake-rule";
import {
  answerAssignmentQuestion,
  askAssignment,
  QUESTION_WAIT,
  readAssignmentQuestion,
} from "../main-session/main-questions";
import { askAgent } from "../main-session/main-session-handed-work";
import { turnsIn } from "../main-session/main-session-turn-state";
import { react } from "../main-session/thread-entries";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  advance,
  on,
  seeding,
  setup,
  setupWorker,
} from "../test-support/test-agent-service";
import { mainSessionToolsOf } from "./main-session-tools";
import { ENDS_WORK } from "./registered-agent-tool";
import { refusalOf } from "./turn-refusal";

test("the main session's question wakes its agent at once; its turn ends only once his words are read, and the reply comes back", async () => {
  const { agent, agentService } = setupWorker();
  const s = on(agentService, agent);
  const asked = askAssignment(
    agentService,
    s.id,
    "Where are we with the plumber?"
  );
  if ("error" in asked) {
    throw new Error(asked.error);
  }
  expect(
    refusalOf(
      agentService,
      ENDS_WORK,
      {},
      { cause: "main_question" } as never,
      null,
      s
    )?.message
  ).toContain("read it (`read_assignment_question`)");
  expect(() =>
    readAssignmentQuestion(agentService, { id: "asg_other" }, asked.id)
  ).toThrow("is no question to asg_other");
  expect(readAssignmentQuestion(agentService, s, asked.id)).toEqual({
    words: "Where are we with the plumber?",
  });
  expect(
    refusalOf(
      agentService,
      ENDS_WORK,
      {},
      { cause: "main_question" } as never,
      null,
      s
    )
  ).toBeNull();
  await answerAssignmentQuestion(
    agentService,
    s,
    asked.id,
    "Waiting on his quote, due Thursday."
  );
  expect(await asked.reply).toBe("Waiting on his quote, due Thursday.");
  // Unanswered, a question goes once a turn of its assignment that began after it ends: its agent is never held by it.
  const late = askAssignment(agentService, s.id, "And the boiler?");
  if ("error" in late) {
    throw new Error(late.error);
  }
  expect(QUESTION_WAIT).toBe(0);
  advance(1000);
  expect(
    refusalOf(
      agentService,
      ENDS_WORK,
      {},
      { cause: "main_question" } as never,
      null,
      s
    )?.message
  ).toContain("read it");
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) values (?1, ?2, 'main_question', ?3, ?3, ?3, 'waited')",
    [agent, s.id, new Date().toISOString()]
  );
  expect(
    refusalOf(
      agentService,
      ENDS_WORK,
      {},
      { cause: "main_question" } as never,
      null,
      s
    )
  ).toBeNull();
  expect(() => readAssignmentQuestion(agentService, s, late.id)).toThrow(
    "is no question"
  );
  // A reply after the main session stopped waiting lands as an entry of its own that follows his ask.
  advance(1000);
  const roof = askAssignment(agentService, s.id, "And the roof?", 7);
  if ("error" in roof) {
    throw new Error(roof.error);
  }
  roof.late();
  expect(
    await answerAssignmentQuestion(agentService, s, roof.id, "Fixed on Monday.")
  ).toEqual({
    answered: roof.id,
    late: true,
  });
  expect(
    agentService.db
      .query("select words, answer, follows from thread_entry")
      .all()
  ).toEqual([]);
  // ... and only while the entry of his ask stands.
  seeding(agentService.db).run(
    "insert into thread_entry (id, asked_at, words) values (7, ?, 'And the roof?')",
    [new Date().toISOString()]
  );
  const again = askAssignment(agentService, s.id, "And the roof now?", 7);
  if ("error" in again) {
    throw new Error(again.error);
  }
  again.late();
  // A block that fails its checks is dropped, as in any answer.
  await answerAssignmentQuestion(
    agentService,
    s,
    again.id,
    'Fixed on Monday.\n```life:items\n["life:nope"]\n```'
  );
  // An entry his deletion blanked takes no reply.
  seeding(agentService.db).run(
    "insert into thread_entry (id, asked_at, deleted_at) values (20, ?1, ?1)",
    [new Date().toISOString()]
  );
  const blanked = askAssignment(agentService, s.id, "And the gate?", 20);
  if ("error" in blanked) {
    throw new Error(blanked.error);
  }
  blanked.late();
  await answerAssignmentQuestion(agentService, s, blanked.id, "Painted.");
  expect(
    agentService.db
      .query(
        "select answer, follows from thread_entry where follows is not null"
      )
      .all()
  ).toEqual([{ answer: "Fixed on Monday.", follows: 7 }]);
  expect(
    agentService.db
      .query("select name from event where assignment_id = ?")
      .all(s.id)
  ).toContainEqual({ name: "main_question" });
  setSystemTime();
});

// Regression (26 Nov 2026): the question was held in the helper's memory, so a restart dropped it and its woken agent
// read nothing.
test("the main session's question outlives a restart of the agent service; its reply then follows his ask", async () => {
  const { agentService, path } = setup();
  const agent = register(agentService, {
    brief: "Test brief",
    runtime: "fake",
  });
  const s = on(agentService, agent);
  seeding(agentService.db).run(
    "insert into thread_entry (id, asked_at, words) values (7, ?, 'And the roof?')",
    [new Date().toISOString()]
  );
  const asked = askAssignment(agentService, s.id, "And the roof?", 7);
  if ("error" in asked) {
    throw new Error(asked.error);
  }
  // Its turn began, then the helper was stopped under it.
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at) values (?1, ?2, 'main_question', ?3, ?3)",
    [agent, s.id, new Date().toISOString()]
  );
  const restarted = { ...agentService, db: openAgentServiceStore(path) };
  endTurnsCutByRestart(restarted);
  expect(
    refusalOf(
      restarted,
      ENDS_WORK,
      {},
      { cause: "main_question" } as never,
      null,
      s
    )?.message
  ).toContain("read it");
  expect(readAssignmentQuestion(restarted, s, asked.id)).toEqual({
    words: "And the roof?",
  });
  expect(
    await answerAssignmentQuestion(restarted, s, asked.id, "Fixed on Monday.")
  ).toEqual({ answered: asked.id, late: true });
  expect(
    restarted.db
      .query(
        "select answer, follows from thread_entry where follows is not null"
      )
      .all()
  ).toEqual([{ answer: "Fixed on Monday.", follows: 7 }]);
  setSystemTime();
});

// Borrowed round 3 (D3): his reaction on an agent's late reply reached no one; it now wakes that agent at once.
test("his reaction on an agent's late reply reaches that agent and wakes it at once; Life's, a removal or one on the main session's answer wakes none", async () => {
  const { agent, agentService } = setupWorker();
  const s = on(agentService, agent);
  seeding(agentService.db).run(
    "insert into thread_entry (id, asked_at, words, answer) values (7, ?, 'And the roof?', 'Asked its agent.')",
    [new Date().toISOString()]
  );
  const asked = askAssignment(agentService, s.id, "And the roof?", 7);
  if ("error" in asked) {
    throw new Error(asked.error);
  }
  asked.late();
  // Its reply is written by its agent service turn, then the turn ends.
  seeding(agentService.db).run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at) values (?1, ?2, 'main_question', ?3, ?3)",
    [agent, s.id, new Date().toISOString()]
  );
  await answerAssignmentQuestion(agentService, s, asked.id, "Fixed on Monday.");
  seeding(agentService.db).run("update event set consumed_at = ?1", [
    new Date().toISOString(),
  ]);
  seeding(agentService.db).run(
    "update turn set ended_at = ?1, outcome = 'waited'",
    [new Date().toISOString()]
  );
  const reply =
    agentService.db
      .query<{ id: number }, []>(
        "select id from thread_entry where follows is not null"
      )
      .get()?.id ?? 0;
  const reacted = () =>
    agentService.db
      .query<EventRow, [string]>(
        "select * from event where assignment_id = ? and name = 'reply.reacted' and consumed_at is null"
      )
      .all(s.id);
  expect(react(agentService.db, 7, "owner", "❤️")).toBe("changed");
  expect(react(agentService.db, reply, "life", "👀")).toBe("changed");
  expect(react(agentService.db, reply, "owner", null)).toBe("unchanged");
  expect(reacted()).toEqual([]);
  expect(react(agentService.db, reply, "owner", "👍")).toBe("changed");
  const [event] = reacted();
  expect(JSON.parse(event?.payload ?? "{}")).toEqual({
    entry: reply,
    follows: 7,
    with: "👍",
  });
  expect(nextWakeOf(s, [], reacted())?.cause).toBe("answer");
  expect(react(agentService.db, reply, "owner", null)).toBe("changed");
  expect(reacted()).toHaveLength(1);
});

// Review of #3704: the main session chooses how long it waits for a reply, never past the agent tool server's idle
// limit (`MCP_IDLE_S`, 130 s), where its call would drop and the reply be lost.
test("wait_seconds: the main session's wait for a reply is its choice, up to 120 seconds", () => {
  const forward = mainSessionToolsOf(setupWorker().agentService).find(
    (t) => t.name === "forward_owner_ask_to_agent"
  );
  const ask = (seconds: number) =>
    forward?.input.safeParse({
      agent: "agt_0a0a",
      kind: "question",
      said: "how is it going?",
      wait_seconds: seconds,
    }).success;
  expect(ask(0)).toBe(true);
  expect(ask(120)).toBe(true);
  expect(ask(121)).toBe(false);
});

test("askAgent: omitting wait_seconds returns immediately and delivers the reply asynchronously on the owner's thread", async () => {
  const { agent, agentService } = setupWorker();
  const s = on(agentService, agent);
  seeding(agentService.db).run(
    "insert into thread_entry (id, asked_at, words) values (7, ?, 'Status?')",
    [new Date().toISOString()]
  );
  turnsIn(agentService.db).set(1, {
    acts: [],
    entry: 7,
    followUps: new Map(),
    isTap: false,
    say: () => undefined,
    words: [{ ask: "entry:7", isSpoken: false, screen: "", text: "Status?" }],
  });
  const receipt = await askAgent(agentService, agent, "Status?", 1, s.id);
  expect(receipt).toMatchObject({
    assignment: s.id,
    delivery: "owner_thread",
    reply: null,
    waiting: false,
  });
  if (!("question" in receipt) || typeof receipt.question !== "string") {
    throw new Error("Expected async receipt with question id");
  }
  const questionId = receipt.question;
  expect(
    await answerAssignmentQuestion(
      agentService,
      s,
      questionId,
      "Quote arrives Thursday."
    )
  ).toEqual({ answered: questionId, late: true });
  expect(
    agentService.db
      .query(
        "select answer, follows from thread_entry where follows is not null"
      )
      .all()
  ).toEqual([{ answer: "Quote arrives Thursday.", follows: 7 }]);
  setSystemTime();
});

test("askAgent: steered second ask in the same turn follows the second entry and withdraws if the second entry is deleted", async () => {
  const { agent, agentService } = setupWorker();
  const s = on(agentService, agent);
  const now = new Date().toISOString();
  seeding(agentService.db).run(
    "insert into thread_entry (id, asked_at, words) values (7, ?1, 'Check my calendar'), (8, ?1, 'Ask the plumber for the quote')",
    [now]
  );
  turnsIn(agentService.db).set(1, {
    acts: [],
    entry: 7,
    followUps: new Map(),
    isTap: false,
    say: () => undefined,
    words: [
      {
        ask: "entry:7",
        isSpoken: false,
        screen: "",
        text: "Check my calendar",
      },
      {
        ask: "entry:8",
        isSpoken: false,
        screen: "",
        text: "Ask the plumber for the quote",
      },
    ],
  });
  const first = await askAgent(
    agentService,
    agent,
    "Ask the plumber for the quote",
    1,
    s.id
  );
  if (!("question" in first) || typeof first.question !== "string") {
    throw new Error("Expected async receipt with question id");
  }
  const q1 = first.question;
  expect(
    await answerAssignmentQuestion(agentService, s, q1, "Quote is 400.")
  ).toEqual({ answered: q1, late: true });
  expect(
    agentService.db
      .query(
        "select answer, follows from thread_entry where follows is not null"
      )
      .all()
  ).toEqual([{ answer: "Quote is 400.", follows: 8 }]);

  // Deleting the steered ask (entry 8) withdraws a pending async question asked from it.
  const second = await askAgent(
    agentService,
    agent,
    "Ask the plumber for the quote",
    1,
    s.id
  );
  if (!("question" in second) || typeof second.question !== "string") {
    throw new Error("Expected async receipt with question id");
  }
  const q2 = second.question;
  seeding(agentService.db).run(
    "update thread_entry set deleted_at = ? where id = 8",
    [now]
  );
  await answerAssignmentQuestion(agentService, s, q2, "Late after delete.");
  expect(
    agentService.db
      .query(
        "select answer, follows from thread_entry where follows is not null"
      )
      .all()
  ).toEqual([{ answer: "Quote is 400.", follows: 8 }]);
  setSystemTime();
});

test("askAgent: passing explicit wait_seconds waits synchronously and returns the reply inline if it arrives in time", async () => {
  const { agent, agentService } = setupWorker();
  const s = on(agentService, agent);
  const pending = askAgent(
    agentService,
    agent,
    "Status?",
    undefined,
    s.id,
    undefined,
    5000
  );
  const row = agentService.db
    .query<{ id: string }, [string]>(
      "select id from main_question where assignment_id = ?"
    )
    .get(s.id);
  if (!row) {
    throw new Error("Expected pending main_question row");
  }
  const answered = await answerAssignmentQuestion(
    agentService,
    s,
    row.id,
    "All green."
  );
  expect(answered).toEqual({ answered: row.id });
  expect(await pending).toEqual({ assignment: s.id, reply: "All green." });
  setSystemTime();
});

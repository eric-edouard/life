import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DAY } from "../core/clock";
import { DESK_STORE } from "../core/paths";
import { setSettings } from "../core/settings";
import { decisionAnswerEventIdOf } from "../events/events";
import type { AgentQuestion } from "../memory/decisions/agent-question-lines";
import { DECISIONS } from "../memory/decisions/agent-question-lines";
import {
  agentQuestionsNow,
  answerAgentQuestion,
  requestDecision,
} from "../memory/decisions/agent-questions";
import { withdrawAnswer } from "../memory/decisions/decision-after-answer";
import { laterPartFailed } from "../sources/contract";
import { undoAnswer, undoOf } from "./answer-undo";

// His Undo (`undoAnswer`): made-up cards and chats throughout.

const OPTIONS = [
  { id: "send", label: "Send it", outgoing: true as const },
  { id: "wait", label: "Wait" },
];
const card = () =>
  requestDecision(
    "desk",
    {
      agent: "agt_0123456789ab",
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      draft: { channel: "whatsapp", text: "Can you come Friday?", to: "Kit" },
      onSilence: "wait",
      options: OPTIONS,
      question: "Send Kit the message?",
      title: "Ask Kit",
    },
    undefined,
    () =>
      Promise.resolve({
        channel: "whatsapp",
        chat: "155@s.whatsapp.net",
        text: "Can you come Friday?",
        to: "Kit Moreau",
      })
  );
const read = (id: string) =>
  agentQuestionsNow().find((d) => d.id === id) as AgentQuestion;

beforeEach(() => rmSync(DECISIONS, { force: true }));
afterEach(() => {
  setSettings({ desk: null });
  rmSync(dirname(DESK_STORE), { force: true, recursive: true });
  rmSync(DECISIONS, { force: true });
});

test("Undo before its agent acted: the answer is withdrawn and the card open again, his next answer the first; after, refused with nothing written", async () => {
  const { id } = await card();
  await answerAgentQuestion(id, ["wait"]);
  expect(undoOf(read(id))).toEqual({ line: null });
  const r = await undoAnswer(id);
  expect(r.changed).toMatchObject({ deleted: false, state: "open" });
  expect(read(id).state).toBe("open");
  expect(read(id).voided?.at(-1)?.undone?.kind).toBe("answer-withdrawn");
  await answerAgentQuestion(id, ["wait"]);
  expect(read(id).state).toBe("answered");
  // Its agent's turn took the answer: no Undo.
  setSettings({ desk: { defaultRuntime: "claude", runtimes: { claude: {} } } });
  mkdirSync(dirname(DESK_STORE), { recursive: true });
  const db = new Database(DESK_STORE, { create: true, strict: true });
  db.run(
    "create table event (assignment_id text, event_id text, name text, payload text, received_at text, consumed_at text, dropped_at text)"
  );
  db.run(
    "create table turn (id integer primary key, assignment_id text, model text, search_usd real, stopped_spending integer)"
  );
  db.run(
    "create table turn_input (turn_id integer, source text, ref text, handed_at text, applied_at text)"
  );
  db.run(
    "insert into event values ('asg_test', ?, 'decision.answered', '{}', '2026-11-18T09:00:00.000Z', null, null)",
    [decisionAnswerEventIdOf(read(id))]
  );
  db.run("insert into turn (id, assignment_id) values (1, 'asg_test')");
  db.run(
    "insert into turn_input select 1, 'event', event_id || '@' || received_at, received_at, received_at from event"
  );
  try {
    const before = readFileSync(DECISIONS, "utf8");
    expect(undoOf(read(id))).toBeNull();
    await expect(undoAnswer(id)).rejects.toThrow("already acted");
    expect(readFileSync(DECISIONS, "utf8")).toBe(before);
  } finally {
    db.close();
  }
});

test("Undo of a sent draft: refused where the chat allows no delete, nothing tried", async () => {
  const { id } = await card();
  await answerAgentQuestion(id, ["send"], undefined, {
    deliver: () => Promise.resolve(["whatsapp:155/1"]),
    via: "connector",
  });
  expect(read(id).send?.kind).toBe("sent");
  // No source in this test deletes: none is offered, and none is tried.
  expect(undoOf(read(id))).toBeNull();
  await expect(undoAnswer(id)).rejects.toThrow("doesn't let Life delete");
  expect(read(id).state).toBe("answered");
});

// Regression case (5 Dec 2026 review): a draft whose later part failed lost the ids of the parts that reached the chat,
// so his Undo could never delete them. They are kept when the next part surely didn't go, and only then.
test("a half-sent draft keeps the ids that went when the next part was not sent, none when it may have gone", async () => {
  const sendWith = async (next: string) => {
    const { id } = await card();
    await answerAgentQuestion(id, ["send"], undefined, {
      deliver: () =>
        Promise.reject(laterPartFailed(new Error(next), ["whatsapp:155/1"], 2)),
      via: "connector",
    });
    return id;
  };
  const known = await sendWith("not sent: no room");
  expect(read(known).send).toMatchObject({
    error: expect.stringContaining("the next was not sent"),
    eventId: "whatsapp:155/1",
    kind: "send-failed",
  });
  const unknown = await sendWith("may have gone: no answer");
  expect(read(unknown).send?.eventId).toBeUndefined();
  // Undo: deleting what went withdraws the half-sent answer; with nothing known to delete, it is refused.
  withdrawAnswer(known, "whatsapp:155/1");
  expect(read(known).state).toBe("open");
  expect(() => withdrawAnswer(unknown)).toThrow("only deleting");
});

test("Undo while the send his answer started is under way: refused with nothing written, so it can never send twice", async () => {
  const { id } = await card();
  let deliver = (_: string[]) => undefined as unknown;
  const handed = new Promise<string[]>((r) => {
    deliver = r as never;
  });
  let started = () => undefined as unknown;
  const delivering = new Promise((r) => {
    started = r as never;
  });
  const sending = answerAgentQuestion(id, ["send"], undefined, {
    deliver: () => {
      started();
      return handed;
    },
    via: "connector",
  });
  await delivering;
  expect(read(id).state).toBe("answered");
  expect(read(id).send).toBeUndefined();
  const before = readFileSync(DECISIONS, "utf8");
  expect(undoOf(read(id))).toBeNull();
  await expect(undoAnswer(id)).rejects.toThrow("under way");
  expect(readFileSync(DECISIONS, "utf8")).toBe(before);
  deliver(["whatsapp:155/1"]);
  await sending;
  expect(read(id).send?.kind).toBe("sent");
});

// Regression case `undo-then-send-again-new-txn` (#2282): every answer sent under the card's id, and Matrix answers a
// repeated transaction id with its first event, so after his Undo deleted it the next Send said "sent" while nothing went.
test("Send, Undo, Send again: the second answer goes under a send id of its own, so a network that dedupes ids sends it", async () => {
  const { id } = await card();
  // A homeserver's rule: one event per transaction id, the first one's for a repeat.
  const events = new Map<string, string>();
  const deliver = (_draft: unknown, txn: string) => {
    events.set(txn, events.get(txn) ?? `whatsapp:155/${events.size + 1}`);
    return Promise.resolve([events.get(txn) ?? ""]);
  };
  await answerAgentQuestion(id, ["send"], undefined, {
    deliver,
    via: "connector",
  });
  expect(read(id).send?.eventId).toBe("whatsapp:155/1");
  withdrawAnswer(id, "whatsapp:155/1");
  await answerAgentQuestion(id, ["send"], undefined, {
    deliver,
    via: "connector",
  });
  expect(read(id).send).toMatchObject({
    eventId: "whatsapp:155/2",
    kind: "sent",
  });
  expect([...events.keys()]).toEqual([id, `${id}.v1`]);
});

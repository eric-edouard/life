import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { mayHaveGone, notSent } from "@life/server/src/core/refused";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { DAY } from "../../core/clock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { requestAnswerEventIdOf } from "../../events/events";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import {
  recordPartsDeleted,
  withdrawAnswer,
} from "../../memory/owner-requests/owner-request-after-answer";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { laterPartFailed } from "../../sources/shared/chat-takes";
import { firstSentAtOf, undoAnswer, undoOf } from "./answer-undo";

// His Undo (`undoAnswer`): made-up cards and chats throughout.

const inTwoDays = () => new Date(Date.now() + 2 * DAY).toISOString();
const OPTIONS = [
  { id: "send", label: "Send it", outgoing: true as const },
  { id: "wait", label: "Wait" },
];
const card = () =>
  submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0123456789ab",
      context: "A made-up reason to ask.",
      deadline: inTwoDays(),
      draft: {
        channel: "whatsapp",
        styleDigest: "none",
        text: "Can you come Friday?",
        to: "Kit",
      },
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
        styleDigest: "none",
        text: "Can you come Friday?",
        to: "Kit Moreau",
      })
  );
const SIGNS_IN = true as const;
/** Marks his answer to card `id` taken by a made-up turn of its agent. */
const takeAnswer = (db: Database, id: string) => {
  db.run(
    "insert into event values ('asg_test', ?, 'requestForOwner.answered', '{}', '2026-11-18T09:00:00.000Z', null, null)",
    [requestAnswerEventIdOf(read(id))]
  );
  db.run(
    "insert into turn_input select 1, 'event', event_id || '@' || received_at, received_at, received_at from event where event_id = ?",
    [requestAnswerEventIdOf(read(id))]
  );
};
const read = (id: string): SubmittedRequestForOwner => {
  const found = agentQuestionsNow().find((d) => d.id === id);
  if (!found) {
    throw new Error(`missing card ${id}`);
  }
  return found;
};

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));
afterEach(() => {
  setSettings({ agentService: null });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(OWNER_REQUESTS, { force: true });
});

test("Undo before its agent acted: the answer is withdrawn and the card open again, his next answer the first; after, refused with nothing written", async () => {
  const { id } = await card();
  await answerSubmittedRequest(id, ["wait"]);
  expect(undoOf(read(id))).toEqual({ line: null });
  const r = await undoAnswer(id);
  expect(r.changed).toMatchObject({ deleted: false, state: "open" });
  expect(read(id).state).toBe("open");
  expect(read(id).voided?.at(-1)?.undone?.kind).toBe("answer-withdrawn");
  await answerSubmittedRequest(id, ["wait"]);
  expect(read(id).state).toBe("answered");
  // Its agent's turn took the answer: no Undo.
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into event values ('asg_test', ?, 'requestForOwner.answered', '{}', '2026-11-18T09:00:00.000Z', null, null)",
    [requestAnswerEventIdOf(read(id))]
  );
  db.run(
    "insert into turn (id, agent_id, assignment_id, cause, started_at) values (1, 'agt_test', 'asg_test', 'answer', '2026-11-18T09:00:00.000Z')"
  );
  db.run(
    "insert into turn_input select 1, 'event', event_id || '@' || received_at, received_at, received_at from event"
  );
  try {
    const before = readFileSync(OWNER_REQUESTS, "utf8");
    expect(undoOf(read(id))).toBeNull();
    await expect(undoAnswer(id)).rejects.toThrow("already acted");
    expect(readFileSync(OWNER_REQUESTS, "utf8")).toBe(before);
  } finally {
    db.close();
  }
});

test("Undo of a sent draft: refused where the chat allows no delete, nothing tried", async () => {
  const { id } = await card();
  await answerSubmittedRequest(id, ["send"], undefined, {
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
  const sendWith = async (next: Error) => {
    const { id } = await card();
    await answerSubmittedRequest(id, ["send"], undefined, {
      deliver: () =>
        Promise.reject(laterPartFailed(next, ["whatsapp:155/1"], 2)),
      via: "connector",
    });
    return id;
  };
  const known = await sendWith(notSent("no room"));
  const knownSend = read(known).send;
  expect(knownSend).toMatchObject({
    eventId: "whatsapp:155/1",
    kind: "send-failed",
  });
  expect(knownSend?.kind === "send-failed" ? knownSend.error : "").toContain(
    "the next was not sent"
  );
  const unknown = await sendWith(mayHaveGone("no answer"));
  expect(read(unknown).send?.eventId).toBeUndefined();
  // Undo: deleting what went withdraws the half-sent answer; with nothing known to delete, it is refused.
  await withdrawAnswer(known, { unsent: "whatsapp:155/1" });
  expect(read(known).state).toBe("open");
  await expect(withdrawAnswer(unknown)).rejects.toThrow("only deleting");
});

// Regression case (19 Dec 2026 audit): an Undo of a several-message send that failed partway recorded nothing, so a
// retry tried the deleted parts again, and the delete window counted from the outcome after the last part.
test("a partway Undo's deleted parts are kept until the answer is voided, and the window counts from the send's start", async () => {
  const { id } = await card();
  await answerSubmittedRequest(id, ["send"], undefined, {
    deliver: async (_d, _txn, steps) => {
      await steps.beforeHandOff?.();
      return ["whatsapp:155/1", "whatsapp:155/2"];
    },
    via: "connector",
  });
  const sent = read(id);
  const startedAt = sent.sendStarted?.at;
  expect(startedAt).toBeDefined();
  if (startedAt === undefined) {
    throw new Error("missing sendStarted");
  }
  expect(
    firstSentAtOf({ ...sent, send: { at: "2099-01-01T00:00:00.000Z" } })
  ).toBe(startedAt);
  await recordPartsDeleted(id, ["whatsapp:155/2"]);
  expect(read(id).partsDeleted?.deleted).toEqual(["whatsapp:155/2"]);
  expect(read(id).state).toBe("answered");
  await withdrawAnswer(id, { unsent: "whatsapp:155/1" });
  expect(read(id).partsDeleted).toBeUndefined();
});

test("Undo while the send his answer started is under way: refused with nothing written, so it can never send twice", async () => {
  const { id } = await card();
  const { promise: handed, resolve: deliver } =
    Promise.withResolvers<string[]>();
  const { promise: delivering, resolve: started } =
    Promise.withResolvers<void>();
  const sending = answerSubmittedRequest(id, ["send"], undefined, {
    deliver: async (_d, _txn, steps) => {
      await steps.beforeHandOff?.();
      started();
      return await handed;
    },
    via: "connector",
  });
  await delivering;
  expect(read(id).state).toBe("answered");
  expect(read(id).send).toBeUndefined();
  const before = readFileSync(OWNER_REQUESTS, "utf8");
  expect(undoOf(read(id))).toBeNull();
  await expect(undoAnswer(id)).rejects.toThrow("under way");
  expect(readFileSync(OWNER_REQUESTS, "utf8")).toBe(before);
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
  const deliver = async (
    _draft: unknown,
    txn: string,
    steps: { beforeHandOff?: () => Promise<void> }
  ) => {
    await steps.beforeHandOff?.();
    events.set(txn, events.get(txn) ?? `whatsapp:155/${events.size + 1}`);
    return [events.get(txn) ?? ""];
  };
  await answerSubmittedRequest(id, ["send"], undefined, {
    deliver,
    via: "connector",
  });
  expect(read(id).send?.eventId).toBe("whatsapp:155/1");
  await withdrawAnswer(id, { unsent: "whatsapp:155/1" });
  await answerSubmittedRequest(id, ["send"], undefined, {
    deliver,
    via: "connector",
  });
  expect(read(id).send).toMatchObject({
    eventId: "whatsapp:155/2",
    kind: "sent",
  });
  expect([...events.keys()]).toEqual([id, `${id}.v1`]);
});

test("undo-added-calendar-event: Undo removes Life's event from the calendar it went to and opens the card; a new add writes again and is the one read", async () => {
  const before = settings();
  setSettings({
    appointmentsCalendar: { account: "me@example.com", calendar: "Trips" },
  });
  const { id } = await submitOwnerRequest("planner", {
    context: "Kit confirmed the course by mail.",
    deadline: inTwoDays(),
    needs: [
      {
        end: "2027-03-01T12:00:00+07:00",
        kind: "event",
        reminders: [60],
        start: "2027-03-01T08:00:00+07:00",
        title: "Dive course, day 1",
      },
    ],
    onSilence: null,
    options: [
      { adds: true, id: "add", label: "Add to calendar" },
      { id: "no", label: "No" },
    ],
    question: "Add this to your calendar?",
    title: "Add the dive course",
  });
  const ids = ["gcal-1", "gcal-2"];
  const add = () =>
    Promise.resolve({
      account: "me@example.com",
      calendar: "Trips",
      eventId: ids.shift() ?? "",
    });
  await answerSubmittedRequest(id, ["add"], undefined, {
    add,
    via: "connector",
  });
  // He moved his appointments to another calendar since: the event is removed from the one it went to.
  setSettings({
    appointmentsCalendar: { account: "me@example.com", calendar: "Life" },
  });
  expect(undoOf(read(id))).toEqual({ line: null });
  const removed: unknown[] = [];
  const remove = (a: object) => {
    removed.push(a);
    return Promise.resolve("gcal-1");
  };
  const r = await undoAnswer(id, remove);
  expect(removed).toEqual([
    expect.objectContaining({
      account: "me@example.com",
      calendar: "Trips",
      eventId: "gcal-1",
    }),
  ]);
  expect(r.changed).toMatchObject({ removed: true, state: "open" });
  expect(read(id).state).toBe("open");
  expect(read(id).added).toBeUndefined();
  await answerSubmittedRequest(id, ["add"], undefined, {
    add,
    via: "connector",
  });
  const addedCard = read(id);
  const { added } = addedCard;
  if (!added) {
    throw new Error("missing added");
  }
  expect(added.eventId).toBe("gcal-2");
  // An add that failed, or one written before the line named its calendar, offers no Undo.
  expect(
    undoOf({
      ...addedCard,
      added: { ...added, error: "off" },
    })
  ).toBeNull();
  expect(
    undoOf({
      ...addedCard,
      added: { ...added, calendar: undefined },
    })
  ).toBeNull();
  setSettings(before);
});

test("Undo of his sign-in stays open after its worker took it (it closes the browser); any other taken answer stays refused", async () => {
  const { id } = await card();
  await answerSubmittedRequest(id, ["wait"]);
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into turn (id, agent_id, assignment_id, cause, started_at) values (1, 'agt_test', 'asg_test', 'answer', '2026-11-18T09:00:00.000Z')"
  );
  takeAnswer(db, id);
  try {
    const taken = read(id);
    // The same taken answer, as if its option were the card's sign-in (`signsIn`).
    const signedIn = {
      ...taken,
      options: taken.options.map((o) =>
        o.id === "wait" ? { ...o, signsIn: SIGNS_IN } : o
      ),
    };
    expect(undoOf(taken)).toBeNull();
    expect(undoOf(signedIn)).toEqual({ line: null });
  } finally {
    db.close();
  }
});

test("undoOf enforces every OPTION_MARK_RULES.undoPolicy variant (never, before_outcome, before_taken)", async () => {
  const { id } = await card();
  await answerSubmittedRequest(id, ["wait"]);
  const base = read(id);
  const withMark = (extra: Record<string, unknown>) => ({
    ...base,
    options: base.options.map((o) =>
      o.id === "wait" ? { ...o, ...extra } : o
    ),
  });

  // never (`runsAdmin`): refused even before taken and with no outcome.
  expect(undoOf(withMark({ runsAdmin: true }))).toBeNull();

  // before_outcome (`ends`, `looks`): allowed with no outcome (non-running), refused once `end` or `doneSeen` lands.
  expect(
    undoOf({
      ...withMark({ ends: "step" }),
      end: {
        at: "2026-11-18T09:00:00.000Z",
        id,
        kind: "ended",
        schemaVersion: 3,
      },
    })
  ).toBeNull();
  expect(
    undoOf({
      ...withMark({ looks: true }),
      doneSeen: {
        at: "2026-11-18T09:00:00.000Z",
        id,
        kind: "done-seen",
        schemaVersion: 3,
        state: "seen",
      },
    })
  ).toBeNull();

  // before_taken (`takes`, `verifiesOwner`): allowed while not taken.
  expect(undoOf(withMark({ takes: "note" }))).toEqual({ line: null });
  expect(undoOf(withMark({ verifiesOwner: true }))).toEqual({ line: null });
});

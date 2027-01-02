import { Database } from "bun:sqlite";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
  test,
} from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { AgentAct } from "../../core/agent-acts";
import { clock, DAY } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_ACTS, AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { readCorrections } from "../../memory/corrections/corrections";
import { cutOf, deletionsOf } from "../../memory/corrections/deletions";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import {
  INSTRUCTIONS,
  OwnerInstruction,
} from "../../memory/matters/instructions";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import {
  Added,
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
} from "../../memory/owner-requests/submitted-request-events";
import {
  APPOINTMENT_EVENTS,
  CORRECTIONS,
  FACT_CHECK_ANSWERS,
  LEDGER,
} from "../../memory/store/memory-paths";
import { AppointmentEvent } from "../../records/appointment-event";
import { Correction } from "../../records/correction";
import { FactCheckAnswer } from "../../records/fact-check-answer";
import { LedgerEntry } from "../../records/ledger-entry";
import { action } from "../../test-data/record-fixtures";
import { OWNER_CHANGES } from "../health/owner-changes";
import { changeSetting } from "../settings/settings-gate";
import { readActionLog } from "./action-log";

// The action log: each act with the owner's words that allowed it. Made-up people.

const clear = () => {
  for (const f of [
    LEDGER,
    INSTRUCTIONS,
    OWNER_REQUESTS,
    OWNER_CHANGES,
    CORRECTIONS,
    FACT_CHECK_ANSWERS,
    APPOINTMENT_EVENTS,
    AGENT_ACTS,
  ]) {
    rmSync(f, { force: true });
  }
};
beforeEach(clear);
afterEach(clear);

test("each act carries his words, newest first; a failed change or a card that did nothing is no act", async () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action(),
    action({
      at: "2026-10-16T10:00:00.000Z",
      id: "entry_bbbbbbbbbbbb",
      result: "failed",
    }),
  ]);
  const rule = appendOwnerInstruction({
    effect: "no-drafts",
    said: "never draft to Kit",
    scope: "person:kit",
    text: "No drafts to Kit",
  });
  const card = await submitOwnerRequest("planner", {
    context: "Kit asked.",
    deadline: new Date(clock().getTime() + DAY).toISOString(),
    onSilence: "wait",
    options: [
      { id: "yes", label: "Yes" },
      { id: "wait", label: "Wait" },
    ],
    question: "Call Kit?",
    title: "Kit",
  });
  await answerSubmittedRequest(card.id, ["yes"]);

  const { acts, more } = readActionLog();
  expect(more).toBe(false);
  expect(acts).toEqual([
    {
      act: "instruction",
      allowedBy: "never draft to Kit",
      at: rule.at,
      ref: rule.id,
      what: "no-drafts on person:kit: No drafts to Kit",
    },
    {
      act: "todo add",
      allowedBy: "write that down in the to-dos",
      at: "2026-10-15T10:00:00.000Z",
      ref: "entry_0123456789ab",
      what: "he asked",
    },
  ]);
  expect(readActionLog({ limit: 1 })).toMatchObject({
    acts: [{ act: "instruction" }],
    more: true,
  });
  expect(readActionLog({ before: rule.at }).acts.map((a) => a.ref)).toEqual([
    "entry_0123456789ab",
  ]);
});

test("what he deleted or cut is no act: an instruction by its id, a ledger line by the words it quotes", () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [action()]);
  const rule = appendOwnerInstruction({
    said: "keep it short",
    scope: "all",
    text: "Short",
  });
  const quote = action().instruction?.ref ?? "";
  const correction = (over: object) => ({
    at: "2026-12-01T11:00:00Z",
    cuts: [],
    kind: "deleted" as const,
    oldHashes: [],
    refs: [],
    said: "remove that",
    schemaVersion: 1 as const,
    shown: [],
    withSources: false,
    ...over,
  });
  expect(
    readActionLog({}, deletionsOf([correction({ refs: [rule.id] })])).acts.map(
      (a) => a.act
    )
  ).toEqual(["todo add"]);
  const cut = deletionsOf([
    correction({ cuts: [cutOf(quote, "write that down", 0, "write".length)] }),
  ]);
  expect(readActionLog({}, cut).acts.map((a) => a.act)).toEqual([
    "instruction",
  ]);
});

// Regression case: handed-context-outlives-a-deletion, in the action log.
test("a start's act leaves out Life's note for the worker", () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: {
        agent: "agent_service",
        agentChange: {
          action: "start",
          context: "The made-up secret beacon",
          name: "Pages",
        },
        confidence: "high",
      },
      kind: "ask",
    }),
  ]);
  const acts = JSON.stringify(readActionLog().acts);
  expect(acts).toContain("Pages");
  expect(acts).not.toContain("beacon");
});

test("his settings, his agents, his corrections and deletions, and his calendar's appointments are acts too", async () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  await changeSetting(
    [{ key: "budget.monthlyUsd", value: 40 }],
    "his tap in his app",
    "tap"
  );
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: {
        agent: "agent_service",
        agentChange: { action: "stop", agent: "agt_0a" },
        confidence: "high",
      },
      kind: "ask",
    }),
  ]);
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2026-12-01T09:00:00Z",
      kind: "outdated",
      note: "I paid Kit back",
      observations: ["obs_0123456789ab"],
      schemaVersion: 1,
    },
    {
      at: "2026-12-01T10:00:00Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["obs_0123456789ab"],
      said: "forget what I owed Kit",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  const event = {
    appointment: "apt_0123456789ab",
    calendar: "cal",
    event: "ev1",
    observations: ["obs_0123456789ab"],
    schemaVersion: 1 as const,
  };
  appendJsonl(APPOINTMENT_EVENTS, AppointmentEvent, [
    { ...event, at: "2026-12-02T09:00:00Z", op: "created" },
    { ...event, at: "2026-12-02T10:00:00Z", op: "refused" },
    // A failed Undo: his no written again at the same instant is no act.
    { ...event, at: "2026-12-02T11:00:00Z", op: "restored" },
    // The Undo's sync wrote another appointment between the two lines: that one stays an act.
    {
      ...event,
      appointment: "apt_bbbbbbbbbbbb",
      at: "2026-12-02T11:00:00Z",
      event: "ev2",
      op: "created",
    },
    { ...event, at: "2026-12-02T11:00:00Z", op: "refused" },
  ]);

  // Read as if nothing were deleted yet: the deletion below covers what the rest is about.
  const { acts } = readActionLog({}, deletionsOf([]));
  expect(acts.map((a) => a.act)).toEqual([
    "setting",
    "appointment added",
    "appointment removed",
    "appointment added",
    "deleted",
    "correction outdated",
    "agent stop",
  ]);
  expect(acts[0]).toMatchObject({
    allowedBy: "his tap in his app",
    ref: "budget.monthlyUsd",
    what: "budget.monthlyUsd set to 40 (was not set)",
  });
  expect(acts.find((a) => a.act === "agent stop")).toMatchObject({
    allowedBy: "write that down in the to-dos",
    what: '{"agent":"agt_0a"}: not applied yet',
  });
  expect(acts.find((a) => a.act === "deleted")).toMatchObject({
    allowedBy: "his words (only their digest is kept)",
    what: 'refs ["obs_0123456789ab"]',
  });
  expect(acts.find((a) => a.act === "correction outdated")?.allowedBy).toBe(
    "I paid Kit back"
  );
  // A correction or an appointment read only from what he deleted since is no act.
  const gone = deletionsOf(
    readCorrections().filter((c) => c.kind === "deleted")
  );
  expect(
    readActionLog({}, gone)
      .acts.map((a) => a.act)
      .filter((a) => a.startsWith("correction") || a.startsWith("appointment"))
  ).toEqual([]);
});

test("what his agents did beyond reading is an act, with the words he gave its assignment; an act no turn holds is not", () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into agent (id, name, brief, runtime, folder, status, created_at) values ('agt_0a', 'Garden', '', 'claude', '', 'active', ''), ('agt_0b', null, '', 'claude', '', 'active', '')"
  );
  db.run(
    "insert into assignment (id, said, matter_id, agent_id, opened_at, opened_by, wait_until) values ('asg_1', 'fix the gate page', null, '', '', 'owner', ''), ('asg_2', null, 'mat_9', '', '', 'owner', ''), ('asg_3', 'older ask', null, '', '', 'owner', '')"
  );
  db.run(
    "insert into turn (agent_id, assignment_id, session, started_at, cause) values ('agt_0a', 'asg_3', 's1', '2026-12-03T08:00:00.000Z', 'start'), ('agt_0a', 'asg_1', 's1', '2026-12-03T09:00:00.000Z', 'start'), ('agt_0b', 'asg_2', 's2', '2026-12-03T09:00:00.000Z', 'start')"
  );
  db.close();
  const act = (session: string, at: string, tool: string, target: string) => ({
    at,
    schemaVersion: 1 as const,
    session,
    target,
    tool,
  });
  appendJsonl(AGENT_ACTS, AgentAct, [
    act("s1", "2026-12-03T09:30:00.000Z", "Bash", "git push"),
    act("s2", "2026-12-03T09:40:00.000Z", "Write", "/r/a.ts"),
    act("s9", "2026-12-03T09:50:00.000Z", "Bash", "rm"),
  ]);
  try {
    expect(
      readActionLog({}, deletionsOf([])).acts.filter(
        (a) => a.act === "agent act"
      )
    ).toEqual([
      {
        act: "agent act",
        allowedBy: "Life's automatic assignment of matter mat_9",
        at: "2026-12-03T09:40:00.000Z",
        ref: "asg_2",
        what: "agt_0b: Write /r/a.ts",
      },
      {
        act: "agent act",
        allowedBy: "fix the gate page",
        at: "2026-12-03T09:30:00.000Z",
        ref: "asg_1",
        what: "Garden: Bash git push",
      },
    ]);
    // An act on a matter he deleted is left out with the matter.
    const gone = deletionsOf([
      {
        at: "2026-12-03T10:00:00Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["mat_9"],
        said: "remove that",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    expect(
      readActionLog({}, gone)
        .acts.filter((a) => a.act === "agent act")
        .map((a) => a.ref)
    ).toEqual(["asg_1"]);
  } finally {
    rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  }
});

test("acts-keep-their-turn: an act T3's tool hook named by its thread is found as that thread's turn; another session finds none", () => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into agent (id, name, brief, runtime, folder, status, created_at) values ('agt_0m', 'Life', '', 'claude', '', 'active', '')"
  );
  db.run(
    "insert into assignment (id, said, matter_id, agent_id, opened_at, opened_by, wait_until) values ('asg_m', 'open a matter for the boiler', null, '', '', 'owner', '')"
  );
  db.run(
    "insert into turn (agent_id, assignment_id, session, started_at, cause) values ('agt_0m', 'asg_m', 't3-thread-1', '2026-12-03T09:00:00.000Z', 'start')"
  );
  db.close();
  const act = (session: string, at: string) => ({
    at,
    schemaVersion: 1 as const,
    session,
    target: "",
    tool: "mcp__agent_service__create_matter",
  });
  appendJsonl(AGENT_ACTS, AgentAct, [
    act("t3-thread-1", "2026-12-03T09:30:00.000Z"),
    act("t3-thread-1", "2026-12-03T09:31:00.000Z"),
    act("t3-thread-other", "2026-12-03T09:32:00.000Z"),
  ]);
  try {
    expect(
      readActionLog({}, deletionsOf([]))
        .acts.filter((a) => a.act === "agent act")
        .map((a) => [a.at, a.ref, a.allowedBy])
    ).toEqual([
      ["2026-12-03T09:31:00.000Z", "asg_m", "open a matter for the boiler"],
      ["2026-12-03T09:30:00.000Z", "asg_m", "open a matter for the boiler"],
    ]);
  } finally {
    rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  }
});

test("an act stamped before a later-appended line still sorts in at order and is never dropped by before paging", () => {
  const baseMs = Date.parse("2026-12-01T10:00:00.000Z");
  const older = Array.from({ length: 40 }, (_, i) =>
    action({
      at: new Date(baseMs + i * 60_000).toISOString(),
      id: `entry_${(i + 1).toString(16).padStart(12, "0")}`,
      why: `older ${i}`,
    })
  );
  const laterAt = "2026-12-01T10:42:00.000Z";
  const earlierAt = "2026-12-01T10:41:00.000Z";
  const newestAt = "2026-12-01T10:43:00.000Z";
  // `earlier` was stamped before `later` (as `hear.ts` or another process can), then appended after it.
  appendJsonl(LEDGER, LedgerEntry, [
    ...older,
    action({ at: laterAt, id: "entry_aaaaaaaaaaaa", why: "later stamped" }),
    action({
      at: earlierAt,
      id: "entry_bbbbbbbbbbbb",
      why: "stamped earlier, appended later",
    }),
    action({ at: newestAt, id: "entry_cccccccccccc", why: "newest" }),
  ]);

  const none = deletionsOf([]);
  const lastOlderId = older.at(-1)?.id ?? "";
  expect(readActionLog({ limit: 4 }, none).acts.map((a) => a.ref)).toEqual([
    "entry_cccccccccccc",
    "entry_aaaaaaaaaaaa",
    "entry_bbbbbbbbbbbb",
    lastOlderId,
  ]);

  // Paging 1 act at a time across the inverted pair returns every act in order.
  const page1 = readActionLog({ limit: 1 }, none);
  const page2 = readActionLog({ before: page1.acts[0]?.at, limit: 1 }, none);
  const page3 = readActionLog({ before: page2.acts[0]?.at, limit: 1 }, none);
  const page4 = readActionLog({ before: page3.acts[0]?.at, limit: 1 }, none);
  expect([
    page1.acts[0]?.ref,
    page2.acts[0]?.ref,
    page3.acts[0]?.ref,
    page4.acts[0]?.ref,
  ]).toEqual([
    "entry_cccccccccccc",
    "entry_aaaaaaaaaaaa",
    "entry_bbbbbbbbbbbb",
    lastOlderId,
  ]);
  expect([page1.more, page2.more, page3.more, page4.more]).toEqual([
    true,
    true,
    true,
    true,
  ]);
});

const PAGE_SIZE = 50;

/** Two pages of his answered fact checks, one each: the newer says more remain, the older ends. */
const ANSWERED_PAGES = [
  { at: "2026-12-01T10:00:00.000Z", obs: "obs_00000000aa01" },
  { at: "2026-12-01T09:00:00.000Z", obs: "obs_00000000aa02" },
];
const answeredPageOf = (q: {
  before?: string;
}): { corrections: Correction[]; more: boolean } => {
  const rows: typeof ANSWERED_PAGES = ANSWERED_PAGES.filter(
    (r) => q.before === undefined || Date.parse(r.at) < Date.parse(q.before)
  ).slice(0, 1);
  return {
    corrections: rows.map((r): Correction => ({
      at: r.at,
      kind: "wrong",
      observations: [r.obs],
      schemaVersion: 1,
    })),
    more: rows[0]?.at === ANSWERED_PAGES[0]?.at,
  };
};

const actionReaderSpies = async () => {
  const [cards, checks] = await Promise.all([
    import("../../memory/owner-requests/owner-request-actions"),
    import("../../memory/index/answered-checks"),
  ]);
  return {
    cards: spyOn(cards, "readCardActs"),
    checks: spyOn(checks, "readAnsweredCorrectionsPage"),
    deleted: { ...deletionsOf([]), refs: new Set(["obs_00000000ab01"]) },
  };
};

describe("action reader contracts", () => {
  test("action-log-window: one owner-reader page per source includes an over-fetch row and filters hidden answers before the limit", async (): Promise<void> => {
    const readers = await actionReaderSpies();
    const query = { before: "2026-12-01T00:15:00.000Z", limit: PAGE_SIZE };
    try {
      readActionLog(query, readers.deleted);
      expect(readers.cards.mock.calls.map(([q]) => q)).toStrictEqual([
        { ...query, after: undefined, limit: PAGE_SIZE + 1 },
      ]);
      expect(readers.checks.mock.calls).toHaveLength(1);
      const checkQuery = readers.checks.mock.calls[0]?.[0];
      expect(checkQuery?.before).toBe(query.before);
      expect(checkQuery?.limit).toBe(PAGE_SIZE + 1);
      expect(typeof checkQuery?.keep).toBe("function");
      const keep = checkQuery?.keep;
      expect([
        keep?.({
          at: query.before,
          kind: "wrong",
          observations: ["obs_00000000ab01"],
          schemaVersion: 1,
        }),
        keep?.({
          at: query.before,
          kind: "wrong",
          observations: ["obs_00000000ab02"],
          schemaVersion: 1,
        }),
      ]).toStrictEqual([false, true]);
    } finally {
      readers.cards.mockRestore();
      readers.checks.mockRestore();
    }
  });

  it("action-log-answered-reads-on: the answered fact checks read their next page while the first says more remain", async (): Promise<void> => {
    const checks = await import("../../memory/index/answered-checks");
    const spy = spyOn(checks, "readAnsweredCorrectionsPage").mockImplementation(
      answeredPageOf
    );
    try {
      const page = readActionLog({ limit: ANSWERED_PAGES.length });
      expect(page.acts.map((a) => a.at)).toStrictEqual(
        ANSWERED_PAGES.map((r) => r.at)
      );
    } finally {
      spy.mockRestore();
    }
  });
});

describe("card-act pagination", () => {
  const counts = { cards: 9, limit: 2 };
  const tied = "2026-12-01T00:13:00.000Z";
  const actedCard = async (i: number): Promise<string> => {
    const card = await submitOwnerRequest("planner", {
      context: "Test dinner is set.",
      deadline: new Date(clock().getTime() + DAY).toISOString(),
      onSilence: "wait",
      options: [
        { id: "yes", label: "Add it" },
        { id: "wait", label: "Wait" },
      ],
      question: "Add the dinner?",
      title: "Dinner",
    });
    await answerSubmittedRequest(card.id, ["yes"]);
    appendJsonl(OWNER_REQUESTS, Added, [
      {
        at: tied,
        id: card.id,
        kind: "added",
        eventId: `cal_${i}`,
        schemaVersion: OWNER_REQUESTS_VERSION,
      },
    ]);
    return card.id;
  };
  it("action-log-card-acts-tied-instant-no-loss: a page finishes all card acts at its last instant", async () => {
    const ids = await Promise.all(
      Array.from({ length: counts.cards }, (_, i) => actedCard(i))
    );
    const older = "2026-12-01T00:12:00.000Z";
    appendJsonl(LEDGER, LedgerEntry, [action({ at: older })]);
    const page = readActionLog({ limit: counts.limit });
    expect(
      page.acts.map((a) => a.ref).sort((a, b) => a.localeCompare(b))
    ).toStrictEqual(ids.sort((a, b) => a.localeCompare(b)));
    expect({
      more: page.more,
      next: readActionLog({
        limit: counts.limit,
        before: page.acts.at(-1)?.at,
      }).acts.map((a) => a.at),
    }).toStrictEqual({ more: true, next: [older] });
  });
});

test("readActionLog normalizes non-UTC before offsets against UTC JSONL and SQLite records while preserving instant ties", async () => {
  const afterInstant = "2026-12-01T05:00:00.000Z";
  const tiedInstant = "2026-12-01T00:15:00.000Z";
  const olderInstant = "2026-12-01T00:14:00.000Z";

  appendJsonl(LEDGER, LedgerEntry, [
    action({ at: olderInstant, id: "entry_000000000001", why: "older" }),
    action({ at: tiedInstant, id: "entry_000000000002", why: "tied" }),
    action({ at: afterInstant, id: "entry_000000000003", why: "after" }),
  ]);
  appendJsonl(FACT_CHECK_ANSWERS, FactCheckAnswer, [
    {
      answer: "false",
      at: olderInstant,
      note: "older check",
      ref: "obs_000000000001",
      schemaVersion: 1,
    },
    {
      answer: "false",
      at: afterInstant,
      note: "after check",
      ref: "obs_000000000002",
      schemaVersion: 1,
    },
  ]);

  const addCardAt = async (at: string, eventId: string): Promise<string> => {
    const card = await submitOwnerRequest("planner", {
      context: "Context.",
      deadline: new Date(clock().getTime() + DAY).toISOString(),
      onSilence: "wait",
      options: [
        { id: "yes", label: "Add" },
        { id: "wait", label: "Wait" },
      ],
      question: "Add?",
      title: `Card ${eventId}`,
    });
    await answerSubmittedRequest(card.id, ["yes"]);
    appendJsonl(OWNER_REQUESTS, Added, [
      {
        at,
        eventId,
        id: card.id,
        kind: "added",
        schemaVersion: OWNER_REQUESTS_VERSION,
      },
    ]);
    return card.id;
  };
  const olderCardId = await addCardAt(olderInstant, "cal_older");
  const tiedCardId = await addCardAt(tiedInstant, "cal_tied");
  await addCardAt(afterInstant, "cal_after");

  const none = deletionsOf([]);
  // 07:15:00.001+07:00 == 00:15:00.001Z: excludes 05:00:00Z (despite "05:" < "07:") and keeps both tied 00:15:00Z acts.
  const page1 = readActionLog(
    { before: "2026-12-01T07:15:00.001+07:00", limit: 1 },
    none
  );
  expect(page1.more).toBe(true);
  expect(page1.acts.map((a) => [a.at, a.ref])).toEqual([
    [tiedInstant, "entry_000000000002"],
    [tiedInstant, tiedCardId],
  ]);

  // 07:15:00+07:00 == 00:15:00.000Z: strictly excludes both 05:00Z and 00:15Z, returning only 00:14Z across JSONL + SQLite.
  const page2 = readActionLog(
    { before: "2026-12-01T07:15:00+07:00", limit: 10 },
    none
  );
  expect(page2.more).toBe(false);
  expect(page2.acts.map((a) => a.at)).toEqual([
    olderInstant,
    olderInstant,
    olderInstant,
  ]);
  expect(new Set(page2.acts.map((a) => a.ref))).toEqual(
    new Set(["entry_000000000001", olderCardId, `correction@${olderInstant}`])
  );

  // Negative offset: 00:00:00-05:00 == 05:00:00.000Z excludes 05:00Z and includes 00:15Z + 00:14Z.
  const neg = readActionLog(
    { before: "2026-12-01T00:00:00-05:00", limit: 10 },
    none
  );
  expect(neg.more).toBe(false);
  expect(neg.acts.every((a) => a.at < afterInstant)).toBe(true);
  expect(neg.acts).toHaveLength(5);
});

test("a line Life converted from a setting is never quoted as his words", () => {
  const text = "Add at most 8 to-dos a day on your own; ask me about the rest.";
  appendJsonl(INSTRUCTIONS, OwnerInstruction, [
    {
      at: "2026-12-22T09:00:00.000Z",
      id: "ins_00000000c0de",
      said: text,
      schemaVersion: 2,
      scope: "to-dos Life adds on its own",
      text,
      via: "converted",
    },
  ]);
  const { acts } = readActionLog();
  expect(acts.find((a) => a.ref === "ins_00000000c0de")?.allowedBy).toBe(
    "a daily limit he had set, not his words"
  );
});

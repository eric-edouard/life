import { Database } from "bun:sqlite";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test as it,
  spyOn,
} from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { estimateOf } from "../../agent-service-reads/agent-service-turn-reads";
import { SPOKEN_KEY } from "../../agent-service-reads/thread-reads";
import { parseChatFileToken } from "../../core/chat-file-token";
import { clock, DAY, SECOND } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import {
  AGENT_SERVICE_PROMPT_SUGGESTION,
  AGENT_SERVICE_STORE,
} from "../../core/paths";
import { pushIdOf } from "../../core/push-id";
import { ASK_JOIN_GAP_MS } from "../../core/quiet";
import { writePrivate } from "../../core/secret";
import { setSettings } from "../../core/settings";
import { StoredDraft } from "../../memory/asks/draft";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { rateSubmittedRequest } from "../../memory/owner-requests/owner-request-after-answer";
import { recordDelivered } from "../../memory/owner-requests/owner-request-delivery";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionCheckOf } from "../../memory/owner-requests/submitted-request-summary";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { HOW_ASKED } from "../../memory/reads/opening-part";
import { shownCardOf } from "../../memory/refs/refs";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { apply } from "../../sources/voice-server/voice-server-feed";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { pageFixture, voiceStore } from "../../test-data/store-fixtures";
import { endSilentMarkedWakes } from "../watcher/marked-wake-ends";
import { ask as recordAsk, readAskForRef } from "./asks";
import {
  itemStateOf,
  readLifeConversation,
  STALLED,
  withMatterIcons,
} from "./life-thread";

// Made-up asks, answers and cards throughout.

const spies: ReturnType<typeof spyOn>[] = [];
let db: Database;
beforeEach(async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_a', 'agt_a', '', 'owner', ''), ('asg_b', 'agt_b', '', 'owner', ''), ('asg_p', 'agt_p', '', 'owner', '')"
  );
  db.run(
    "insert into agent (id, status, created_at, brief, runtime, folder) values ('agt_a', 'active', '', '', 'claude', ''), ('agt_b', 'active', '', '', 'claude', ''), ('agt_p', 'active', '', '', 'claude', '')"
  );
  const who = await import("../../memory/people/read-people");
  const people = await who.readPeople();
  spies.push(
    spyOn(await import("./inbox"), "readOpenRequests").mockResolvedValue([]),
    spyOn(who, "readPeople").mockResolvedValue(people),
    spyOn(
      await import("../../memory/matters/matters"),
      "readMatterBook"
    ).mockResolvedValue([])
  );
});
afterEach(() => {
  db.close();
  for (const s of spies.splice(0)) {
    s.mockRestore();
  }
  setSettings({ agentService: null });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(OWNER_REQUESTS, { force: true });
});

const entry = (words: string, refs: string[]) =>
  db.run(
    "insert into thread_entry (asked_at, words, answer, refs, answered_at) values (?, ?, 'An answer.', ?, ?)",
    [
      new Date(Date.now() - 60_000).toISOString(),
      words,
      JSON.stringify(refs),
      new Date().toISOString(),
    ]
  );

describe("recovering a disconnected ask", () => {
  it("only the paired phone reading the exact push gets its spoken answer key", async () => {
    const key = "entry_0123456789ab";
    entry("Check the plants", []);
    db.run("update thread_entry set ask_key = ?", [key]);
    const pushId = pushIdOf("thread:1");
    expect(
      JSON.stringify(await readLifeConversation({ isHisPhone: true }))
    ).not.toContain(key);
    expect(
      JSON.stringify(await readLifeConversation({ pushId }))
    ).not.toContain(key);
    expect(
      JSON.stringify(await readLifeConversation({ pushId, isHisPhone: true }))
    ).toContain(key);
  });

  it("only the phone receives the ask UUID to reconcile its pending row", async () => {
    const askKey = crypto.randomUUID();
    entry("Hello", []);
    db.run("update thread_entry set ask_key = ?", [askKey]);
    expect(JSON.stringify(await readLifeConversation())).not.toContain(askKey);
    expect(
      JSON.stringify(await readLifeConversation({ isHisPhone: true }))
    ).toContain(askKey);
  });
});

describe("a spoken ask's wake", () => {
  it("carries the start of the phone's own wake mark it matched, on the page and on its push's read", async () => {
    const marked = "job-a:0@2026-10-19T10:02:01.000Z";
    const unmarked = "job-b:0@2026-10-19T10:09:01.000Z";
    const spoken = (ref: string, wakeStart?: string) =>
      recordAsk(
        {
          at: "2026-10-19T10:02:01.000Z",
          quote: "Hey Life, water the plants",
          ref,
        },
        {
          agent: AGENT_SERVICE_ID,
          confidence: "high",
          conversation: "conv_a",
          turns: [0],
          ...(wakeStart === undefined ? {} : { wakeStart }),
        },
        "watch",
        "heard its wake"
      );
    spoken(marked, "2026-10-19T10:02:00.500Z");
    spoken(unmarked);
    const keyOf = (ref: string) => readAskForRef(ref)?.id ?? "";
    entry("Hey Life, water the plants", []);
    entry("Hey Life, check the mail", []);
    entry("Typed, never spoken", []);
    db.run("update thread_entry set ask_key = ? where id = 1", [keyOf(marked)]);
    db.run("update thread_entry set ask_key = ? where id = 2", [
      keyOf(unmarked),
    ]);
    const page = await readLifeConversation({ isHisPhone: true });
    const wakeOf = (read: unknown) =>
      z
        .object({
          items: z.array(
            z.object({
              id: z.number().optional(),
              wakeStart: z.string().optional(),
            })
          ),
        })
        .parse(read)
        .items.flatMap((i) =>
          i.id === undefined ? [] : [[i.id, i.wakeStart ?? null]]
        );
    expect(wakeOf(page)).toStrictEqual([
      [1, "2026-10-19T10:02:00.500Z"],
      [2, null],
      [3, null],
    ]);
    expect(page).toMatchObject({ askJoinGapMs: ASK_JOIN_GAP_MS });
    const pushed = await readLifeConversation({ pushId: pushIdOf("thread:1") });
    expect(wakeOf(pushed)).toStrictEqual([[1, "2026-10-19T10:02:00.500Z"]]);
  });
});

it("a marked wake the hearing dropped ends as an entry whose spoken key carries its wake's start, so the phone ends that wake's Listening", async () => {
  const store = voiceStore();
  const wakeStart = new Date(Date.now() - 5 * 60_000).toISOString();
  apply(
    store,
    pageFixture({
      jobs: [
        {
          captureEnd: wakeStart,
          captureStart: wakeStart,
          endedOnSilence: true,
          id: "job-thread-wake",
          state: "failed",
          wakeRange: { end: wakeStart, start: wakeStart },
        },
      ],
    }),
    wakeStart
  );
  endSilentMarkedWakes(store, new Map(), Date.now());
  store.db.close();
  const key = readAskForRef("wake:job-thread-wake")?.id ?? "";
  expect(key).toMatch(SPOKEN_KEY);
  // The entry the intake opens for it (`openEntry`, keyed by the ask's id) with its line, no words.
  entry("", []);
  db.run(
    "update thread_entry set ask_key = ?, answer = null, error = 'x', answered_at = ? where id = 1",
    [key, new Date().toISOString()]
  );
  const page = z
    .object({
      items: z.array(
        z.object({
          id: z.number().optional(),
          wakeStart: z.string().optional(),
          words: z.string().optional(),
        })
      ),
    })
    .parse(await readLifeConversation({ isHisPhone: true }));
  expect(page.items.find((i) => i.id === 1)).toMatchObject({
    wakeStart,
    words: "",
  });
});

it("an ask with no answer past ten minutes reads as ended unanswered; a newer one is still under way", async () => {
  const ask = (minutesAgo: number) =>
    db.run(
      "insert into thread_entry (asked_at, words, refs) values (?, 'Made-up ask', '[]')",
      [new Date(Date.now() - minutesAgo * 60_000).toISOString()]
    );
  ask(11);
  ask(1);
  const { items } = (await readLifeConversation()) as {
    items: { error: string | null }[];
  };
  expect(items.map((i) => i.error)).toEqual([STALLED, null]);
});

it("a thread item's one state: open needs him unless his Later holds it; answered runs, waits on someone or is settled; withdrawn or lapsed is outdated", () => {
  expect(itemStateOf({ isOpen: true, running: false })).toBe("needs_you");
  expect(
    itemStateOf({
      isOpen: true,
      later: "2026-11-19T09:00:00.000Z",
      running: false,
    })
  ).toBe("later");
  const answered = { state: "answered" as const };
  expect(
    itemStateOf({ isOpen: false, requestForOwner: answered, running: true })
  ).toBe("under_way");
  expect(
    itemStateOf({
      isOpen: false,
      matterStatus: "waiting_on_someone",
      requestForOwner: answered,
      running: false,
    })
  ).toBe("waiting_on_someone");
  expect(
    itemStateOf({ isOpen: false, requestForOwner: answered, running: false })
  ).toBe("settled");
  expect(
    itemStateOf({
      isOpen: false,
      requestForOwner: { state: "withdrawn" },
      running: false,
    })
  ).toBe("outdated");
});

// His opening screen in three parts (his words of 4 Dec 2026): what waits on him now, Life's questions, done or still on.
it("the opening screen: a plain greeting, and each part's asks in the inbox's order; the cards the thread lacks ride with it", async () => {
  const check = (ref: string, group: string, isBlocking?: boolean) =>
    ({
      at: null,
      group,
      matter: null,
      onMatters: [],
      ref,
      ...(isBlocking !== undefined && {
        [HOW_ASKED]: { isBlocking, isMoveHidden: false },
      }),
    }) as never;
  spies.push(
    spyOn(await import("./inbox"), "readOpenRequests").mockResolvedValue([
      check("fix:signed-out/line", "fix"),
      // Not delivered yet (the gate holds it): on no part.
      check("dec_b", "agent question"),
      check("move:due", "your move", true),
      check("move:later", "your move", false),
      check("voice:v1", "voice"),
      check("new:m1", "new matter"),
      check("ending:m2", "ending"),
    ])
  );
  const first = (await readLifeConversation()) as {
    items: { ref?: string }[];
    opening: { asks: { ref: string }[] };
  };
  expect(first).toMatchObject({
    opening: {
      greeting: "Hi",
      parts: [
        {
          part: "now",
          refs: ["fix:signed-out/line", "move:due"],
          says: "Here's what's waiting on you right now:",
        },
        {
          part: "questions",
          refs: ["voice:v1", "new:m1"],
          says: "When you have a moment, I have a few questions:",
        },
        {
          part: "done",
          // What Life has evidence is done first, then his step not due (his pick of 6 Dec 2026).
          refs: ["ending:m2", "move:later"],
          says: "Done, or still on?",
        },
      ],
    },
  });
  expect((first.opening as { subtitle?: string }).subtitle).toBeUndefined();
  // His steps and endings stay out of the thread; the phone draws them from `opening.asks`.
  const inThread = first.items.map((i) => i.ref);
  expect(inThread).not.toContain("move:due");
  expect(inThread).not.toContain("ending:m2");
  expect(first.opening.asks.map((a) => a.ref)).toEqual([
    "move:due",
    "ending:m2",
    "move:later",
  ]);
  const older = await readLifeConversation({ before: clock().toISOString() });
  expect((older as { opening?: unknown }).opening).toBeUndefined();
});

it("an entry whose answer cites what he deleted is hidden; a blanked entry is gone; the rest show, oldest first", async () => {
  entry("What did Kit say?", ["obs_000000000001"]);
  entry("When is the dentist?", ["obs_000000000002"]);
  db.run(
    "insert into thread_entry (asked_at, words, deleted_at) values (?, null, ?)",
    [new Date().toISOString(), new Date().toISOString()]
  );
  spies.push(
    spyOn(
      await import("../../memory/corrections/corrections"),
      "deletionsNow"
    ).mockReturnValue({ refs: new Set(["obs_000000000001"]) } as never)
  );
  const page = (await readLifeConversation()) as {
    earlier: string | null;
    items: { kind: string; words?: string }[];
    version: string;
  };
  expect(page.items.map((i) => i.words)).toEqual(["When is the dentist?"]);
  expect(page.earlier).toBeNull();
  expectWire("read_life_conversation", { ...page, version: "fixed" }, true);
  expect(await readLifeConversation({ ifNot: page.version })).toMatchObject({
    unchanged: true,
  });
});

it("a correction to an entry's event zone refreshes the thread version", async () => {
  entry("An earlier exchange", []);
  const zone = spyOn(
    await import("../../memory/time/zone-store"),
    "readEventZone"
  ).mockReturnValue("Asia/Bangkok");
  spies.push(zone);
  const first = await readLifeConversation();
  expect(first).toMatchObject({ items: [{ timeZone: "Asia/Bangkok" }] });
  zone.mockReturnValue("Europe/Paris");
  const next = await readLifeConversation({ ifNot: first.version });
  expect(next).toMatchObject({ items: [{ timeZone: "Europe/Paris" }] });
  expect(next.version).not.toBe(first.version);
});

it("the phone can continue a failed diagnostic ask from history", async () => {
  const { RUN_FAILURE } = await import("../../wire/main-session-wire");
  entry("Check recording settings", []);
  db.run("update thread_entry set answer = null, error = ?", [
    RUN_FAILURE.stream,
  ]);
  expect(await readLifeConversation({ isHisPhone: true })).toMatchObject({
    items: [{ id: 1, canContinue: true, error: RUN_FAILURE.stream }],
  });
});

it("an agent's late reply is an entry of its own that follows his ask", async () => {
  entry("How is the boiler going?", []);
  db.run(
    "insert into thread_entry (asked_at, answer, answered_at, follows) values (?1, 'The plumber comes Thursday.', ?1, 1)",
    [new Date(Date.now() - 30_000).toISOString()]
  );
  const page = (await readLifeConversation()) as {
    items: { follows?: number | null; words?: string | null }[];
  };
  expect(page.items.map((i) => [i.words, i.follows])).toEqual([
    ["How is the boiler going?", null],
    [null, 1],
  ]);
  expectWire(
    "read_life_conversation_late_reply",
    { ...page, version: "fixed" },
    true
  );
});

it("an entry carries its handed work (kind, estimate, whether it runs, its matter) and both sides' reactions", async () => {
  entry("Find me a plumber", []);
  db.run(
    "update assignment set matter_id = 'matter_plumber' where id = 'asg_a'"
  );
  const at = new Date(Date.now() - 50_000).toISOString();
  db.run("update thread_entry set reactions = ? where id = 1", [
    JSON.stringify([
      { at, by: "life", with: "👀" },
      { at, by: "owner", with: "👍" },
    ]),
  ]);
  db.run(
    "insert into handed_work (entry_id, assignment_id, kind, handed_at) values (1, 'asg_a', 'research', ?), (1, 'asg_b', 'reply', ?)",
    [at, at]
  );
  db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at) values ('agt_a', 'asg_a', 'start', ?, ?)",
    [at, at]
  );
  db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, ended_at) values ('agt_b', 'asg_b', 'start', ?, ?)",
    [new Date(Date.now() - 40_000).toISOString(), new Date().toISOString()]
  );
  const page = (await readLifeConversation()) as {
    items: {
      handed: { kind: string; matter: string | null; running: boolean }[];
    }[];
  };
  expect(
    page.items[0]?.handed.map((h) => [h.kind, h.running, h.matter])
  ).toEqual([
    ["research", true, "matter_plumber"],
    ["reply", false, null],
  ]);
  expectWire(
    "read_life_conversation_handed",
    { ...page, version: "fixed" },
    true
  );
});

it("handed work runs only during a begun turn, and shows its agent's quiet line: what it does now, its eta as the time from the hand-over", async () => {
  entry("Tidy my made-up garden photos", []);
  const at = new Date(Date.now() - 60_000).toISOString();
  db.run(
    "insert into handed_work (entry_id, assignment_id, kind, handed_at) values (1, 'asg_p', 'project', ?)",
    [at]
  );
  // Its first look ended. An open assignment alone is not running.
  db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, ended_at) values ('agt_p', 'asg_p', 'start', ?, ?)",
    [at, new Date().toISOString()]
  );
  const eta = new Date(Date.parse(at) + 7_200_000).toISOString();
  db.run(
    "insert into quiet_line (assignment_id, doing, eta, at, rev) values ('asg_p', 'Sorting 2023', ?, ?, 'r1')",
    [eta, at]
  );
  const handed = async () =>
    (
      (await readLifeConversation()) as {
        items: {
          handed: {
            doing: string | null;
            estimateMs: number;
            running: boolean;
          }[];
        }[];
      }
    ).items[0]?.handed[0];
  expect(await handed()).toMatchObject({ running: false, doing: null });
  db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values ('agt_p','asg_p','start',?)",
    [at]
  );
  expect((await handed())?.running).toBe(false);
  db.run("update turn set begun_at = ? where ended_at is null", [at]);
  expect(await handed()).toMatchObject({
    doing: "Sorting 2023",
    estimateMs: 7_200_000,
    running: true,
  });
  const updateEta = (value: string) =>
    db.run("update quiet_line set eta = ? where assignment_id = 'asg_p'", [
      value,
    ]);
  updateEta(new Date(Date.parse(at) + 20_000).toISOString());
  expect(await handed()).toMatchObject({
    doing: "Sorting 2023",
    estimateMs: 20_000,
  });
  const fallback = estimateOf(db, "project");
  updateEta(new Date(Date.parse(at) - 1).toISOString());
  expect(await handed()).toMatchObject({
    doing: "Sorting 2023",
    estimateMs: fallback,
  });
  updateEta("not an instant");
  expect(await handed()).toMatchObject({
    doing: "Sorting 2023",
    estimateMs: fallback,
  });
  updateEta(eta);
  // His deletion naming that line hides it at once: no words, no eta.
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: new Date().toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["quiet:asg_p@r1"],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  const hidden = await handed();
  expect(hidden?.doing).toBeNull();
  expect(hidden?.estimateMs).not.toBe(7_200_000);
  db.run("drop table quiet_line");
  expect(await handed()).toMatchObject({
    doing: null,
    estimateMs: fallback,
    running: true,
  });
  db.run("update assignment set closed_at = ? where id = 'asg_p'", [
    new Date().toISOString(),
  ]);
  expect(await handed()).toMatchObject({ running: false, activity: "unknown" });
  db.run(
    "update turn set ended_at = ?, outcome = 'failed' where ended_at is null",
    [new Date().toISOString()]
  );
  expect(await handed()).toMatchObject({ running: false, activity: "failed" });
  db.run("insert into cursor (name,value) values ('work:1:asg_p',?)", [
    JSON.stringify({ deliveredAt: at }),
  ]);
  expect(await handed()).toMatchObject({
    running: false,
    activity: "reported",
  });
});

it("an entry his deletion names is hidden at read, before the agent service blanks it", async () => {
  entry("Where is the spare key?", []);
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: new Date().toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["thread:1"],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  try {
    const page = await readLifeConversation();
    expect("items" in page && page.items).toEqual([]);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

it("How am I doing? shows on the first card he answered in the app that day, with his mark", async () => {
  const now = new Date(Date.now() - 3_600_000);
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0123456789ab",
      ask: "Pick a day for the plumber",
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      onSilence: null,
      options: [
        { id: "tue", label: "Tuesday" },
        { id: "wed", label: "Wednesday" },
      ],
      question: "Which day suits you?",
      recommended: "tue",
      title: "Book the plumber",
    },
    now
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, now);
  await answerSubmittedRequest(id, ["tue"], undefined, {
    now,
    via: "connector",
  });
  rateSubmittedRequest(id, "good", now);
  // The asker's turn has not taken his answer yet.
  db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values ('asg_a', ?, 'requestForOwner.answered', '{}', '')",
    [`${id}.answered`]
  );
  const page = (await readLifeConversation()) as {
    items: {
      ref?: string;
      requestForOwner: { rate?: unknown };
      state?: string;
    }[];
  };
  const answered = page.items.find((i) => i.ref === id);
  expect(answered?.requestForOwner.rate).toEqual({ mark: "good" });
  expect(answered?.state).toBe("under_way");
  expectWire(
    "read_life_conversation_answered",
    { ...page, version: "fixed" },
    true
  );
});

it("a closed card on the page: a second poll with nothing changed reads no people (#2569)", async () => {
  const now = new Date(Date.now() - 3_600_000);
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0123456789ab",
      ask: "Pick a day for the plumber",
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      onSilence: null,
      options: [
        { id: "tue", label: "Tuesday" },
        { id: "wed", label: "Wednesday" },
      ],
      question: "Which day suits you?",
      title: "Book the plumber",
    },
    now
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, now);
  await answerSubmittedRequest(id, ["tue"], undefined, {
    now,
    via: "connector",
  });
  const readPeople = spies[1];
  const first = (await readLifeConversation()) as { version: string };
  const reads = readPeople.mock.calls.length;
  expect(await readLifeConversation({ ifNot: first.version })).toMatchObject({
    version: first.version,
  });
  expect(readPeople.mock.calls.length).toBe(reads);
});

it("an old open card shows only on the first page; after it closes it belongs to its dated page", async () => {
  const asked = new Date(Date.now() - 10 * 86_400_000);
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      onSilence: null,
      options: [
        { id: "yes", label: "Yes" },
        { icon: "drop", id: "no", label: "No" },
      ],
      question: "Order the cake?",
      title: "Order the cake",
    },
    asked
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, asked);
  const checks = spyOn(
    await import("./inbox"),
    "readOpenRequests"
  ).mockResolvedValue([
    {
      at: asked.toISOString(),
      group: "agent question",
      matter: null,
      onMatters: [],
      ref: id,
    },
  ] as never);
  const first = (await readLifeConversation()) as {
    items: { ref?: string }[];
    opening: { parts: { refs: string[] }[] };
  };
  expect(first.items.map((i) => i.ref)).toContain(id);
  expect(first.opening.parts[0]?.refs).toEqual([id]);
  const before = new Date(asked.getTime() + 86_400_000).toISOString();
  const older = (await readLifeConversation({ before })) as typeof first;
  expect(older.items.map((i) => i.ref)).not.toContain(id);
  await answerSubmittedRequest(id, ["yes"], undefined, { via: "connector" });
  checks.mockResolvedValue([]);
  const closed = (await readLifeConversation({ before })) as {
    items: { requestForOwner?: { options?: unknown }; ref?: string }[];
  };
  expect(closed.items.map((i) => i.ref)).toContain(id);
  // The closed copy keeps each option's icon, so his phone still tells a drop from a done once the card is gone.
  expect(
    closed.items.find((i) => i.ref === id)?.requestForOwner?.options
  ).toEqual([
    { id: "yes", label: "Yes", takes: null },
    { icon: "drop", id: "no", label: "No", plainNo: true, takes: null },
  ]);
});

const check = (ref: string, group: string, at: string | null) =>
  ({
    about: [],
    at,
    group,
    matter: null,
    onMatters: [],
    ref,
  }) as never;

it("an open fix check is on the first page with 100 older asks; ending checks are no ask at all", async () => {
  const checks = [
    ...Array.from({ length: 100 }, (_, i) =>
      check(`name:p${i}`, "name", "2026-11-20T10:00:00.000Z")
    ),
    check("fix:signed-out/line", "fix", null),
    ...["a", "b", "c"].map((m) => check(`ending:${m}`, "ending", null)),
  ];
  spyOn(await import("./inbox"), "readOpenRequests").mockResolvedValue(checks);
  const { items } = (await readLifeConversation()) as {
    items: { ref?: string; state: string }[];
  };
  expect(items.some((i) => i.ref === "fix:signed-out/line")).toBe(true);
  expect(items.some((i) => i.ref?.startsWith("ending:"))).toBe(false);
  expect(items.filter((i) => i.state === "needs_you")).toHaveLength(101);
});

// Regression case home-lost-your-move (4 Dec 2026): his urgent your move cards left his opening screen with the thread;
// they ride in `opening` (its part and its card), never in the thread.
it("a due your move card opens his screen, never the thread", async () => {
  entry("Who drives me tomorrow?", []);
  spyOn(await import("./inbox"), "readOpenRequests").mockResolvedValue([
    check("voice:v1", "voice", null),
    {
      ...(check("move:m1/step", "your move", null) as object),
      [HOW_ASKED]: { isBlocking: true, isMoveHidden: false },
    },
  ] as never);
  const { items, opening } = (await readLifeConversation()) as {
    items: { at: string; kind: string; ref?: string }[];
    opening: { asks: { ref: string }[]; parts: { refs: string[] }[] };
  };
  expect(opening.parts[0]?.refs).toEqual(["move:m1/step"]);
  expect(opening.asks.map((a) => a.ref)).toEqual(["move:m1/step"]);
  expect(items.map((i) => i.ref).filter(Boolean)).toEqual(["voice:v1"]);
});

it("a card carries its matters' icons for the row's face; a matter with none stays as it was", () => {
  const looks = new Map([
    ["matter_leak", { icon: "water", status: "moving" as const }],
    ["matter_vague", { status: "moving" as const }],
  ]);
  const card = withMatterIcons(
    {
      matter: { id: "matter_leak", name: "Fix the leak" },
      onMatters: [{ id: "matter_vague", name: "Flat" }],
      ref: "dec_1",
    },
    looks
  );
  expect(card as unknown).toEqual({
    matter: { icon: "water", id: "matter_leak", name: "Fix the leak" },
    onMatters: [{ id: "matter_vague", name: "Flat" }],
    ref: "dec_1",
  });
  expect(withMatterIcons({ matter: null, onMatters: [] }, looks).matter).toBe(
    null
  );
});

// Regression case other-message-files-open: the phone reads cards here, not only from read_pending_owner_requests.
it("other-message-files-open: read_life_conversation mints recent and quoted chat-file tokens after version checks, for open and closed cards", async () => {
  const now = new Date(clock().getTime() - SECOND);
  const file = { kind: "photo", name: "picture.jpg" };
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      context: "A made-up reply with a photo.",
      deadline: new Date(now.getTime() + DAY).toISOString(),
      draft: {
        channel: "imessage",
        onMessage: "imessage:parent",
        styleDigest: "none",
        text: "Yes",
        to: "Test Ana",
      },
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Reply?",
      title: "Reply to the photo",
    },
    now,
    (draft) =>
      Promise.resolve(
        StoredDraft.parse({
          ...draft,
          chat: "+15550001111",
          files: undefined,
          quoted: { file, sender: "Test Ana", text: "" },
          recent: [
            {
              at: now.toISOString(),
              file,
              id: "imessage:recent",
              sender: {
                kind: "person",
                name: "Test Ana",
                ref: "person:test-ana",
              },
            },
          ],
        })
      )
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, now);
  const asked = agentQuestionsNow().find((q) => q.id === id);
  if (!asked) {
    throw new Error("Missing fixture card");
  }
  const open = spyOn(
    await import("./inbox"),
    "readOpenRequests"
  ).mockResolvedValue([
    {
      ...shownCardOf(agentQuestionCheckOf(asked, { statuses: {} })),
      confirm: [],
      matter: null,
      openingPart: null,
      pushId: "0123456789abcdef",
    },
  ]);
  spies.push(open);
  const cardWire = z.object({
    items: z.array(
      z.object({
        ref: z.string().optional(),
        requestForOwner: z
          .object({
            draft: z.object({
              quoted: z.object({ file: z.object({ token: z.string() }) }),
              recent: z.array(
                z.object({ file: z.object({ token: z.string() }) })
              ),
            }),
          })
          .optional(),
      })
    ),
  });
  const first = await readLifeConversation();
  const card = cardWire
    .parse(first)
    .items.find((i) => i.ref === id)?.requestForOwner;
  expect(parseChatFileToken(card?.draft.recent[0]?.file.token ?? "")).toEqual({
    c: "+15550001111",
    i: "imessage:recent",
    p: { file: 0 },
    s: "imessage",
  });
  expect(parseChatFileToken(card?.draft.quoted.file.token ?? "")).toEqual({
    c: "+15550001111",
    i: "imessage:parent",
    p: { file: 0 },
    s: "imessage",
  });
  expectWire(
    "read_life_conversation_chat_files",
    JSON.parse(
      JSON.stringify({ ...first, version: "fixed" }, (key, value) =>
        key === "token" ? "cf_fixture" : value
      )
    ),
    true
  );
  expect(await readLifeConversation({ ifNot: first.version })).toMatchObject({
    unchanged: true,
  });
  await answerSubmittedRequest(id, ["wait"], undefined, {
    now,
    via: "connector",
  });
  open.mockResolvedValue([]);
  const closed = cardWire
    .parse(await readLifeConversation())
    .items.find((i) => i.ref === id)?.requestForOwner;
  expect(closed?.draft.recent[0]?.file.token).toStartWith("cf_");
  expect(closed?.draft.quoted.file.token).toStartWith("cf_");
});

it("thread-step-deleted: a closed card on a step he deleted leaves his conversation too, as the card itself would (DRAFT_READERS.lifeThread)", async () => {
  const asked = new Date(Date.now() - 60_000);
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      onSilence: null,
      options: [
        { id: "yes", label: "Yes" },
        { icon: "drop", id: "no", label: "No" },
      ],
      question: "Order the cake?",
      title: "Order the cake",
    },
    asked
  );
  // The card rests on a made-up step (no matter here to hold one, so it is written into its stored line).
  writeFileSync(
    OWNER_REQUESTS,
    readFileSync(OWNER_REQUESTS, "utf-8").replace(
      `"id":"${id}",`,
      `"id":"${id}","subject":"obs_0000000000c7",`
    )
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, asked);
  await answerSubmittedRequest(id, ["yes"], undefined, { via: "connector" });
  const refs = async () => JSON.stringify(await readLifeConversation());
  expect(await refs()).toContain(id);
  spies.push(
    spyOn(
      await import("../../memory/corrections/corrections"),
      "deletionsNow"
    ).mockReturnValue({ ...NO_DELETIONS, refs: new Set(["obs_0000000000c7"]) })
  );
  expect(await refs()).not.toContain(id);
});

it("thread-waiting-hidden: a draft waiting its turn on another asker's card into the same chat never shows in his conversation, even delivered (DRAFT_READERS.lifeThread)", async () => {
  const asked = new Date(Date.now() - 60_000);
  const draft = {
    channel: "whatsapp",
    styleDigest: "none",
    text: "See you at seven",
    to: "Climbing group",
  };
  const readChat = () => Promise.resolve({ ...draft, chat: "120363@g.us" });
  const ask = (agent: string) =>
    submitOwnerRequest(
      "agent_service",
      {
        agent,
        context: "A made-up reason to ask.",
        deadline: new Date(Date.now() + 2 * DAY).toISOString(),
        draft,
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "skip", label: "Skip" },
        ],
        question: "Send this to the group?",
        title: "Reply to the group",
      },
      asked,
      readChat
    );
  const holder = await ask("agt_0a0a");
  const waiting = await ask("agt_0b0b");
  for (const id of [holder.id, waiting.id]) {
    recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, asked);
  }
  expect(agentQuestionsNow().find((d) => d.id === waiting.id)?.state).toBe(
    "waiting"
  );
  const shown = JSON.stringify(await readLifeConversation());
  expect(shown).toContain(holder.id);
  expect(shown).not.toContain(waiting.id);
});

it("a deletion outside the current page changes its version and only the phone gets the original key", async () => {
  const key = "12345678-1234-1234-1234-123456789abc";
  db.run(
    "insert into thread_entry (asked_at, words, ask_key) values (?, ?, ?)",
    [new Date(clock().getTime() - 7 * DAY).toISOString(), "Old ask", key]
  );
  const refs = new Set<string>();
  spies.push(
    spyOn(
      await import("../../memory/corrections/corrections"),
      "deletionsNow"
    ).mockReturnValue({ ...NO_DELETIONS, refs })
  );
  const first = await readLifeConversation({ isHisPhone: true });
  refs.add("thread:1");
  const next = await readLifeConversation({
    isHisPhone: true,
    ifNot: first.version,
  });
  expect(next).toMatchObject({ items: [], deleted: [{ id: 1, askKey: key }] });
  expect(next.version).not.toBe(first.version);
  expect(JSON.stringify(await readLifeConversation())).not.toContain(key);
});

it("promptSuggestion is included only for the latest answered reply entry (steered turns included), bumps version, and hides on older pages or deletions", async () => {
  const now = clock().toISOString();
  db.run(
    "insert into thread_entry (id, asked_at, words, answer, answered_at, turn_id) values (1, ?, 'Check flights', 'Found 2 flights.', ?, 10)",
    [now, now]
  );
  rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
  const before = await readLifeConversation({ isHisPhone: true });
  expect(
    "promptSuggestion" in before ? before.promptSuggestion : undefined
  ).toBeUndefined();

  writePrivate(
    AGENT_SERVICE_PROMPT_SUGGESTION,
    JSON.stringify({ entry: 1, text: "Book the morning one" })
  );
  const withSuggestion = await readLifeConversation({
    ifNot: before.version,
    isHisPhone: true,
  });
  expect(withSuggestion).toMatchObject({
    promptSuggestion: { entry: 1, text: "Book the morning one" },
  });
  expect(withSuggestion.version).not.toBe(before.version);

  // A steered follow-up shares turn_id = 10 (replyEntry = 1) and still gets entry 1's suggestion.
  db.run(
    "insert into thread_entry (id, asked_at, words, answer, answered_at, turn_id) values (2, ?, 'Non-stop only', '', ?, 10)",
    [now, now]
  );
  const steered = await readLifeConversation({ isHisPhone: true });
  expect(steered).toMatchObject({
    promptSuggestion: { entry: 1, text: "Book the morning one" },
  });

  // Older page never carries promptSuggestion.
  const older = await readLifeConversation({
    before: new Date(clock().getTime() - DAY).toISOString(),
    isHisPhone: true,
  });
  expect(
    "promptSuggestion" in older ? older.promptSuggestion : undefined
  ).toBeUndefined();

  // A newer unanswered ask hides the previous turn's suggestion.
  db.run(
    "insert into thread_entry (id, asked_at, words) values (3, ?, 'Wait, check hotels too')",
    [now]
  );
  const running = await readLifeConversation({ isHisPhone: true });
  expect(
    "promptSuggestion" in running ? running.promptSuggestion : undefined
  ).toBeUndefined();
  rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
});

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { estimateOf } from "../../agent-service-reads/agent-service-turn-reads";
import { parseChatFileToken } from "../../core/chat-file-token";
import { clock, DAY, SECOND } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { StoredDraft } from "../../memory/asks/draft";
import { answerSubmittedRequest } from "../../memory/owner-requests/answer-submitted-request";
import { rateSubmittedRequest } from "../../memory/owner-requests/owner-request-after-answer";
import { recordDelivered } from "../../memory/owner-requests/owner-request-delivery";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { DECISIONS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionCheckOf } from "../../memory/owner-requests/submitted-request-summary";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { HOW_ASKED } from "../../memory/reads/opening-part";
import { shownCardOf } from "../../memory/refs/refs";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  itemStateOf,
  readThread,
  STALLED,
  withMatterIcons,
} from "./life-thread";

// Made-up asks, answers and cards throughout.

const spies: ReturnType<typeof spyOn>[] = [];
let db: Database;
beforeEach(async () => {
  rmSync(DECISIONS, { force: true });
  setSettings({ desk: { defaultRuntime: "claude", runtimes: { claude: {} } } });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, notes_path, wait_until) values ('asg_a', 'agt_a', '', 'owner', '', ''), ('asg_b', 'agt_b', '', 'owner', '', ''), ('asg_p', 'agt_p', '', 'owner', '', '')"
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
  setSettings({ desk: null });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(DECISIONS, { force: true });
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

test("an ask with no answer past ten minutes reads as ended unanswered; a newer one is still under way", async () => {
  const ask = (minutesAgo: number) =>
    db.run(
      "insert into thread_entry (asked_at, words, refs) values (?, 'Made-up ask', '[]')",
      [new Date(Date.now() - minutesAgo * 60_000).toISOString()]
    );
  ask(11);
  ask(1);
  const { items } = (await readThread()) as {
    items: { error: string | null }[];
  };
  expect(items.map((i) => i.error)).toEqual([STALLED, null]);
});

test("a thread item's one state: open needs him unless his Later holds it; answered runs, waits on someone or is settled; withdrawn or lapsed is outdated", () => {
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
    itemStateOf({ decision: answered, isOpen: false, running: true })
  ).toBe("under_way");
  expect(
    itemStateOf({
      decision: answered,
      isOpen: false,
      matterStatus: "waiting_on_someone",
      running: false,
    })
  ).toBe("waiting_on_someone");
  expect(
    itemStateOf({ decision: answered, isOpen: false, running: false })
  ).toBe("settled");
  expect(
    itemStateOf({
      decision: { state: "withdrawn" },
      isOpen: false,
      running: false,
    })
  ).toBe("outdated");
});

// His opening screen in three parts (his words of 4 Dec 2026): what waits on him now, Life's questions, done or still on.
test("the opening screen: a plain greeting, and each part's asks in the inbox's order; the cards the thread lacks ride with it", async () => {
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
  const first = (await readThread()) as {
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
  // His steps and endings stay out of the thread; the phone draws them from `opening.asks`.
  const inThread = first.items.map((i) => i.ref);
  expect(inThread).not.toContain("move:due");
  expect(inThread).not.toContain("ending:m2");
  expect(first.opening.asks.map((a) => a.ref)).toEqual([
    "move:due",
    "ending:m2",
    "move:later",
  ]);
  const older = await readThread({ before: new Date().toISOString() });
  expect((older as { opening?: unknown }).opening).toBeUndefined();
});

test("an entry whose answer cites what he deleted is hidden; a blanked entry is gone; the rest show, oldest first", async () => {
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
  const page = (await readThread()) as {
    earlier: string | null;
    items: { kind: string; words?: string }[];
    version: string;
  };
  expect(page.items.map((i) => i.words)).toEqual(["When is the dentist?"]);
  expect(page.earlier).toBeNull();
  expectWire("read_life_conversation", { ...page, version: "fixed" }, true);
  expect(await readThread({ ifNot: page.version })).toMatchObject({
    unchanged: true,
  });
});

test("a correction to an entry's event zone refreshes the thread version", async () => {
  entry("An earlier exchange", []);
  const zone = spyOn(
    await import("../../memory/time/zone-store"),
    "readEventZone"
  ).mockReturnValue("Asia/Bangkok");
  spies.push(zone);
  const first = await readThread();
  expect(first).toMatchObject({ items: [{ timeZone: "Asia/Bangkok" }] });
  zone.mockReturnValue("Europe/Paris");
  const next = await readThread({ ifNot: first.version });
  expect(next).toMatchObject({ items: [{ timeZone: "Europe/Paris" }] });
  expect(next.version).not.toBe(first.version);
});

test("an agent's late reply is an entry of its own that follows his ask", async () => {
  entry("How is the boiler going?", []);
  db.run(
    "insert into thread_entry (asked_at, answer, answered_at, follows) values (?1, 'The plumber comes Thursday.', ?1, 1)",
    [new Date(Date.now() - 30_000).toISOString()]
  );
  const page = (await readThread()) as {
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

test("an entry carries its handed work (kind, estimate, whether it runs, its matter) and both sides' reactions", async () => {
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
  // The reply's agent finished its first turn after the hand-over; the research is still going.
  db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, ended_at) values ('agt_b', 'asg_b', 'start', ?, ?)",
    [new Date(Date.now() - 40_000).toISOString(), new Date().toISOString()]
  );
  const page = (await readThread()) as {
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

test("a project's handed work runs until its assignment closes, and shows its agent's quiet line: what it does now, its eta as the time from the hand-over", async () => {
  entry("Tidy my made-up garden photos", []);
  const at = new Date(Date.now() - 60_000).toISOString();
  db.run(
    "insert into handed_work (entry_id, assignment_id, kind, handed_at) values (1, 'asg_p', 'project', ?)",
    [at]
  );
  // Its first look ended: a project still runs.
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
      (await readThread()) as {
        items: {
          handed: {
            doing: string | null;
            estimateMs: number;
            running: boolean;
          }[];
        }[];
      }
    ).items[0]?.handed[0];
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
  expect((await handed())?.running).toBe(false);
});

test("an entry his deletion names is hidden at read, before the agent service blanks it", async () => {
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
    const page = await readThread();
    expect("items" in page && page.items).toEqual([]);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("How am I doing? shows on the first card he answered in the app that day, with his mark", async () => {
  const now = new Date(Date.now() - 3_600_000);
  const { id } = await submitOwnerRequest(
    "desk",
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
    "insert into event (assignment_id, event_id, name, payload, received_at) values ('asg_a', ?, 'decision.answered', '{}', '')",
    [`${id}.answered`]
  );
  const page = (await readThread()) as {
    items: { decision: { rate?: unknown }; ref?: string; state?: string }[];
  };
  const answered = page.items.find((i) => i.ref === id);
  expect(answered?.decision.rate).toEqual({ mark: "good" });
  expect(answered?.state).toBe("under_way");
  expectWire(
    "read_life_conversation_answered",
    { ...page, version: "fixed" },
    true
  );
});

test("a closed card on the page: a second poll with nothing changed reads no people (#2569)", async () => {
  const now = new Date(Date.now() - 3_600_000);
  const { id } = await submitOwnerRequest(
    "desk",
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
  const readPeople = spies[1] as ReturnType<typeof spyOn>;
  const first = (await readThread()) as { version: string };
  const reads = readPeople.mock.calls.length;
  expect(await readThread({ ifNot: first.version })).toMatchObject({
    version: first.version,
  });
  expect(readPeople.mock.calls.length).toBe(reads);
});

test("an old open card shows only on the first page; after it closes it belongs to its dated page", async () => {
  const asked = new Date(Date.now() - 10 * 86_400_000);
  const { id } = await submitOwnerRequest(
    "desk",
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
  const first = (await readThread()) as {
    items: { ref?: string }[];
    opening: { parts: { refs: string[] }[] };
  };
  expect(first.items.map((i) => i.ref)).toContain(id);
  expect(first.opening.parts[0]?.refs).toEqual([id]);
  const before = new Date(asked.getTime() + 86_400_000).toISOString();
  const older = (await readThread({ before })) as typeof first;
  expect(older.items.map((i) => i.ref)).not.toContain(id);
  await answerSubmittedRequest(id, ["yes"], undefined, { via: "connector" });
  checks.mockResolvedValue([]);
  const closed = (await readThread({ before })) as {
    items: { decision?: { options?: unknown }; ref?: string }[];
  };
  expect(closed.items.map((i) => i.ref)).toContain(id);
  // The closed copy keeps each option's icon, so his phone still tells a drop from a done once the card is gone.
  expect(closed.items.find((i) => i.ref === id)?.decision?.options).toEqual([
    { id: "yes", label: "Yes", takes: null },
    { icon: "drop", id: "no", label: "No", takes: null },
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

test("an open fix check is on the first page with 100 older asks; ending checks are no ask at all", async () => {
  const checks = [
    ...Array.from({ length: 100 }, (_, i) =>
      check(`name:p${i}`, "name", "2026-11-20T10:00:00.000Z")
    ),
    check("fix:signed-out/line", "fix", null),
    ...["a", "b", "c"].map((m) => check(`ending:${m}`, "ending", null)),
  ];
  spyOn(await import("./inbox"), "readOpenRequests").mockResolvedValue(checks);
  const { items } = (await readThread()) as {
    items: { ref?: string; state: string }[];
  };
  expect(items.some((i) => i.ref === "fix:signed-out/line")).toBe(true);
  expect(items.some((i) => i.ref?.startsWith("ending:"))).toBe(false);
  expect(items.filter((i) => i.state === "needs_you")).toHaveLength(101);
});

// Regression case home-lost-your-move (4 Dec 2026): his urgent your move cards left his opening screen with the thread;
// they ride in `opening` (its part and its card), never in the thread.
test("a due your move card opens his screen, never the thread", async () => {
  entry("Who drives me tomorrow?", []);
  spyOn(await import("./inbox"), "readOpenRequests").mockResolvedValue([
    check("voice:v1", "voice", null),
    {
      ...(check("move:m1/step", "your move", null) as object),
      [HOW_ASKED]: { isBlocking: true, isMoveHidden: false },
    },
  ] as never);
  const { items, opening } = (await readThread()) as {
    items: { at: string; kind: string; ref?: string }[];
    opening: { asks: { ref: string }[]; parts: { refs: string[] }[] };
  };
  expect(opening.parts[0]?.refs).toEqual(["move:m1/step"]);
  expect(opening.asks.map((a) => a.ref)).toEqual(["move:m1/step"]);
  expect(items.map((i) => i.ref).filter(Boolean)).toEqual(["voice:v1"]);
});

test("a card carries its matters' icons for the row's face; a matter with none stays as it was", () => {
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
test("other-message-files-open: read_life_conversation mints recent and quoted chat-file tokens after version checks, for open and closed cards", async () => {
  const now = new Date(clock().getTime() - SECOND);
  const file = { kind: "photo", name: "picture.jpg" };
  const { id } = await submitOwnerRequest(
    "desk",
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
        decision: z
          .object({
            draft: z.object({
              quoted: z.object({ file: z.object({ token: z.string() }) }),
              recent: z.array(
                z.object({ file: z.object({ token: z.string() }) })
              ),
            }),
          })
          .optional(),
        ref: z.string().optional(),
      })
    ),
  });
  const first = await readThread();
  const card = cardWire.parse(first).items.find((i) => i.ref === id)?.decision;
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
  expect(await readThread({ ifNot: first.version })).toMatchObject({
    unchanged: true,
  });
  await answerSubmittedRequest(id, ["wait"], undefined, {
    now,
    via: "connector",
  });
  open.mockResolvedValue([]);
  const closed = cardWire
    .parse(await readThread())
    .items.find((i) => i.ref === id)?.decision;
  expect(closed?.draft.recent[0]?.file.token).toStartWith("cf_");
  expect(closed?.draft.quoted.file.token).toStartWith("cf_");
});

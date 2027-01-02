import { Database } from "bun:sqlite";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  test as it,
  spyOn,
} from "bun:test";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import * as agentChoices from "../../agent-service-reads/agent-choices";
import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { estimateOf } from "../../agent-service-reads/agent-service-turn-reads";
import { parseChatFileToken } from "../../core/chat-file-token";
import { clock, DAY, SECOND } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { pushIdOf } from "../../core/push-id";
import { setSettings } from "../../core/settings";
import { StoredDraft } from "../../memory/asks/draft";
import { HOW_ASKED } from "../../memory/asks/what-waits";
import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { copyMatchOf } from "../../memory/delete-from-memory";
import { ICON_PICKS } from "../../memory/ledger/icon-picks";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { agentQuestionCheckOf } from "../../memory/needs-owner/submitted-request-summary";
import {
  rateSubmittedRequest,
  withdrawAnswer,
} from "../../memory/owner-requests/owner-request-after-answer";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { shownCardOf } from "../../memory/refs/refs";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { buildServer } from "../http/mcp";
import type { readOpenRequests } from "../open-requests/open-requests";
import { AGENT_PAGE_CHARS, agentPageOf } from "./agent-page";
import {
  deletionThreadReads,
  itemStateOf,
  readLifeConversation,
  STALLED,
  withMatterIcons,
} from "./life-thread";

type OpenRequestForOwner = Awaited<ReturnType<typeof readOpenRequests>>[number];

// Made-up asks, answers and cards throughout.

const spies: { mockRestore: () => void }[] = [];
let readPeopleSpy: { mock: { calls: unknown[] }; mockRestore: () => void };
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
  readPeopleSpy = spyOn(who, "readPeople").mockResolvedValue(people);
  spies.push(
    spyOn(
      await import("../open-requests/open-requests"),
      "readOpenRequests"
    ).mockResolvedValue([]),
    readPeopleSpy,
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

const fullPage = async (opts?: Parameters<typeof readLifeConversation>[0]) => {
  const page = await readLifeConversation(opts);
  if (!("items" in page)) {
    throw new Error("expected full thread page");
  }
  return page;
};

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
  it("only an owner app reading the exact push gets its spoken answer key", async () => {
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

  it("only owner apps can reconcile steered asks through read_life_conversation", async () => {
    entry("Start", []);
    entry("Follow up", []);
    const key = crypto.randomUUID();
    db.run("update thread_entry set turn_id = 42");
    db.run("update thread_entry set ask_key = ?, answer = '' where id = 2", [
      key,
    ]);
    for (const [claims, allowed] of [
      [{ agent: undefined, macApp: true }, true],
      [{ agent: undefined, phone: true }, true],
      [{ agent: undefined }, false],
      [{ agent: "Orbit" }, false],
    ] as const) {
      const result = await rpc(await token(claims), "tools/call", {
        arguments: {},
        name: "read_life_conversation",
      });
      const wire = result.wire.join("");
      expect(wire).toContain(claims.agent ? "paired as an agent" : "Follow up");
      expect(wire.includes(key)).toBe(allowed);
      expect(/"replyEntry":\s*1/.test(wire)).toBe(allowed);
    }
  });

  it("the phone receives the ask UUID to reconcile its pending row", async () => {
    const askKey = crypto.randomUUID();
    entry("Hello", []);
    db.run("update thread_entry set ask_key = ?", [askKey]);
    expect(JSON.stringify(await readLifeConversation())).not.toContain(askKey);
    expect(
      JSON.stringify(await readLifeConversation({ isHisPhone: true }))
    ).toContain(askKey);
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
  const { items } = await fullPage();
  expect(items.map((i) => (i.kind === "entry" ? i.error : null))).toEqual([
    STALLED,
    null,
  ]);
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

// Nothing he has waiting may become unreachable (the owner, 23 Dec 2026): the first page holds every open request, so a
// link, an answer's items block, a matter or a person's page can draw any of them.
it("the first page holds every open request of Life's own, his steps and endings included; one an agent asked only once delivered; an older page none", async () => {
  spies.push(
    spyOn(
      await import("../open-requests/open-requests"),
      "readOpenRequests"
    ).mockResolvedValue([
      check("fix:signed-out/line", "fix", null),
      // Not delivered yet: the gate holds it.
      check("dec_b", "agent question", null),
      check("move:due", "your move", null),
      check("voice:v1", "voice", null),
      check("ending:m2", "ending", null),
      check("move:hidden", "your move", null, {
        [HOW_ASKED]: { isMoveHidden: true },
      }),
    ])
  );
  const refsOf = (page: Awaited<ReturnType<typeof fullPage>>) =>
    page.items
      .map((i) => ("ref" in i && typeof i.ref === "string" ? i.ref : ""))
      .toSorted((a, b) => a.localeCompare(b));
  const first = await fullPage();
  expect(refsOf(first)).toEqual([
    "ending:m2",
    "fix:signed-out/line",
    "move:due",
    "voice:v1",
  ]);
  expect(first).not.toHaveProperty("opening");
  const older = await fullPage({ before: clock().toISOString() });
  expect(refsOf(older)).toEqual([]);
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
    ).mockReturnValue({
      ...NO_DELETIONS,
      refs: new Set(["obs_000000000001"]),
    })
  );
  const page = await fullPage();
  expect(
    page.items.map((i) => (i.kind === "entry" ? i.words : undefined))
  ).toEqual(["When is the dentist?"]);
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

it("an agent's late reply is an entry of its own that follows his ask", async () => {
  entry("How is the boiler going?", []);
  db.run(
    "insert into thread_entry (asked_at, answer, answered_at, follows) values (?1, 'The plumber comes Thursday.', ?1, 1)",
    [new Date(Date.now() - 30_000).toISOString()]
  );
  const page = await fullPage();
  expect(
    page.items.map((i) =>
      i.kind === "entry" ? [i.words, i.follows] : undefined
    )
  ).toEqual([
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
    "insert into handed_work (ask, entry_id, assignment_id, kind, handed_at) values ('ask_a', 1, 'asg_a', 'research', ?), ('ask_b', 1, 'asg_b', 'reply', ?)",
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
  const page = await fullPage();
  const firstItem = page.items[0];
  expect(
    firstItem?.kind === "entry"
      ? firstItem.handed.map((h) => [h.kind, h.running, h.matter])
      : undefined
  ).toEqual([
    ["research", true, "matter_plumber"],
    ["reply", false, null],
  ]);
  expectWire(
    "read_life_conversation_handed",
    { ...page, version: "fixed" },
    true
  );
  // With T3's catalog read, each row names its provider, for its mark on his phone.
  spies.push(
    spyOn(agentChoices, "readAgentChoices").mockReturnValue({
      at: new Date().toISOString(),
      instances: [
        {
          driver: "claudeAgent",
          instanceId: "claude",
          label: "Claude",
          models: [],
        },
      ],
    })
  );
  expect(await readLifeConversation()).toMatchObject({
    items: [
      { handed: [{ provider: "claudeAgent" }, { provider: "claudeAgent" }] },
    ],
  });
});

it("handed work runs only during a begun turn, and shows its agent's quiet line: what it does now, its eta as the time from the hand-over", async () => {
  entry("Tidy my made-up garden photos", []);
  const at = new Date(Date.now() - 60_000).toISOString();
  db.run(
    "insert into handed_work (ask, entry_id, assignment_id, kind, handed_at) values ('ask_p', 1, 'asg_p', 'project', ?)",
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
  const handed = async () => {
    const item = (await fullPage()).items[0];
    return item?.kind === "entry" ? item.handed[0] : undefined;
  };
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
  db.run("insert into cursor (name,value) values ('work:1:ask_p',?)", [
    JSON.stringify({ deliveredAt: at }),
  ]);
  expect(await handed()).toMatchObject({
    running: false,
    activity: "reported",
  });
});

it("handed work carries a readable title and explicit wait details even without a Matter", async () => {
  entry("Yes, tell me", []);
  const at = new Date(Date.now() - 60_000).toISOString();
  const waitUntil = new Date(Date.now() + 3_600_000).toISOString();
  db.run(
    "insert into handed_work (ask, entry_id, assignment_id, kind, handed_at) values ('ask_w', 1, 'asg_p', 'other', ?)",
    [at]
  );
  db.run(
    "update assignment set wait_reason = 'Tell him when entry_0123456789ab is live: T3 98765432', wait_until = ?, wait_is_default = 0 where id = 'asg_p'",
    [waitUntil]
  );
  db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) values ('agt_p', 'asg_p', 'answer', ?, ?, ?, 'waited')",
    [at, at, new Date().toISOString()]
  );
  db.run(
    "insert into quiet_line (assignment_id, doing, eta, at, rev) values ('asg_p', 'Watching for the fix to go live', null, ?, 'r_watch')",
    [at]
  );
  const HandedPage = z.object({
    items: z.array(
      z.object({
        handed: z.array(
          z
            .object({
              doing: z.string().nullable(),
              running: z.boolean(),
              title: z.string().optional(),
              waiting: z.boolean().optional(),
              waitUntil: z.string().optional(),
            })
            .strict()
        ),
      })
    ),
  });
  const readHanded = async () => {
    const raw = await fullPage();
    const entries = raw.items.flatMap((item) =>
      item.kind === "entry" ? [item] : []
    );
    expect(entries[0]?.handed[0]).not.toHaveProperty("waitReason");
    return HandedPage.parse({
      items: entries.map((item) => ({
        handed: item.handed.map(
          ({ doing, running, title, waiting, waitUntil: until }) => ({
            doing,
            running,
            ...(title === undefined ? {} : { title }),
            ...(waiting === undefined ? {} : { waiting }),
            ...(until === undefined ? {} : { waitUntil: until }),
          })
        ),
      })),
    }).items[0]?.handed[0];
  };
  expect(await readHanded()).toMatchObject({
    doing: null,
    running: false,
    title: "Watching for the fix to go live",
    waiting: true,
    waitUntil,
  });
  // Explicit agent name takes priority over the quiet line.
  db.run("update agent set name = 'Release watcher' where id = 'agt_p'");
  expect(await readHanded()).toMatchObject({ title: "Release watcher" });
  // Internal defaults ("first turn" or wait_is_default = 1) never leak as wait details.
  db.run(
    "update assignment set wait_reason = 'first turn', wait_is_default = 0 where id = 'asg_p'"
  );
  const firstTurn = await readHanded();
  expect(firstTurn?.waiting).toBeUndefined();
  expect(firstTurn?.waitUntil).toBeUndefined();
  db.run(
    "update assignment set wait_reason = 'default wait: idle', wait_is_default = 1 where id = 'asg_p'"
  );
  const defaultWait = await readHanded();
  expect(defaultWait?.waiting).toBeUndefined();
  expect(defaultWait?.waitUntil).toBeUndefined();
  // Stopped handed work exposes activity: "stopped" and its plain stopped outcome.
  db.run(
    "update handed_work set kind = 'booking' where assignment_id = 'asg_p'"
  );
  db.run(
    "insert or replace into cursor (name, value) values ('work:' || (select entry_id from handed_work where assignment_id = 'asg_p') || ':' || (select ask from handed_work where assignment_id = 'asg_p'), ?)",
    [
      JSON.stringify({
        ask: "a",
        deliveredAt: at,
        stoppedAt: at,
      }),
    ]
  );
  const stoppedRaw = await fullPage();
  const stoppedItem = stoppedRaw.items[0];
  expect(
    stoppedItem !== undefined && "handed" in stoppedItem
      ? stoppedItem.handed[0]
      : undefined
  ).toMatchObject({
    activity: "stopped",
    kind: "booking",
    outcome: "Stopped, nothing booked",
    running: false,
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
  const page = await fullPage();
  const answered = page.items.find((i) => "ref" in i && i.ref === id);
  expect(
    answered !== undefined &&
      "requestForOwner" in answered &&
      "rate" in answered.requestForOwner
      ? answered.requestForOwner.rate
      : undefined
  ).toEqual({ mark: "good" });
  expect(
    answered !== undefined && "state" in answered ? answered.state : undefined
  ).toBe("under_way");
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
  const first = await readLifeConversation();
  const reads = readPeopleSpy.mock.calls.length;
  expect(await readLifeConversation({ ifNot: first.version })).toMatchObject({
    version: first.version,
  });
  expect(readPeopleSpy.mock.calls.length).toBe(reads);
});

it("an approved scheduled message stays on the first page, whole, until it goes", async () => {
  const asked = new Date(Date.now() - 3 * 86_400_000);
  const sendAt = new Date(Date.now() + 86_400_000).toISOString();
  const draft = { channel: "whatsapp", text: "Happy birthday!", to: "Ana" };
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      draft,
      onSilence: null,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { icon: "drop", id: "no", label: "Don't send" },
      ],
      question: "Send it?",
      sendAt,
      title: "Happy birthday Ana",
    },
    asked,
    () =>
      Promise.resolve({
        ...draft,
        chat: "5550100@s.whatsapp.net",
        to: "Ana Valdez (WA) (5550100@s.whatsapp.net)",
      })
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, asked);
  await answerSubmittedRequest(id, ["send"], undefined, { via: "connector" });
  const isIt = (i: object) => "ref" in i && i.ref === id;
  const page = await fullPage();
  const row = page.items.find(isIt);
  expect(row).toHaveProperty("requestForOwner.cardVersion");
  expect(row).toMatchObject({
    isOpen: true,
    later: null,
    requestForOwner: {
      matter: null,
      scheduledFor: sendAt,
    },
    state: "scheduled",
  });
  const before = new Date(asked.getTime() + 86_400_000).toISOString();
  expect((await fullPage({ before })).items.some(isIt)).toBe(false);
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
    await import("../open-requests/open-requests"),
    "readOpenRequests"
  ).mockResolvedValue([check(id, "agent question", asked.toISOString())]);
  const first = await fullPage();
  expect(first.items.map((i) => ("ref" in i ? i.ref : undefined))).toContain(
    id
  );
  const before = new Date(asked.getTime() + 86_400_000).toISOString();
  const older = await fullPage({ before });
  expect(
    older.items.map((i) => ("ref" in i ? i.ref : undefined))
  ).not.toContain(id);
  await answerSubmittedRequest(id, ["yes"], undefined, { via: "connector" });
  checks.mockResolvedValue([]);
  const closed = await fullPage({ before });
  expect(closed.items.map((i) => ("ref" in i ? i.ref : undefined))).toContain(
    id
  );
  // The closed copy keeps each option's icon, so his phone still tells a drop from a done once the card is gone.
  const closedItem = closed.items.find((i) => "ref" in i && i.ref === id);
  expect(
    closedItem !== undefined && "requestForOwner" in closedItem
      ? closedItem.requestForOwner.options
      : undefined
  ).toEqual([
    { id: "yes", label: "Yes", takes: null },
    { icon: "drop", id: "no", label: "No", plainNo: true, takes: null },
  ]);
});

const Page = z.object({
  items: z.array(
    z.object({
      isOpen: z.boolean().optional(),
      ref: z.string().optional(),
      requestForOwner: z.unknown(),
    })
  ),
});
const pageItemOf = async (ref: string) =>
  Page.parse(await readLifeConversation()).items.find((i) => i.ref === ref);

const check = (
  ref: string,
  group: RequestForOwner["group"],
  at: string | null,
  extra?: Partial<OpenRequestForOwner>
): OpenRequestForOwner => ({
  about: [],
  asker: "life",
  at,
  cardVersion: "v1",
  clips: [],
  confirm: [],
  context: null,
  deadline: null,
  draft: null,
  goal: null,
  group,
  isWaitingOnOwner: true,
  kind: "fix",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: null,
  notSent: null,
  onMatters: [],
  onSilence: null,
  options: [],
  pushId: `push:${ref}`,
  question: "",
  ref,
  ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
  said: null,
  since: null,
  subject: null,
  title: "",
  ...extra,
});

it("an open fix check is on the first page with 100 older asks", async () => {
  const checks = [
    ...Array.from({ length: 100 }, (_, i) =>
      check(`name:p${i}`, "name", "2026-11-20T10:00:00.000Z")
    ),
    check("fix:signed-out/line", "fix", null),
  ];
  spyOn(
    await import("../open-requests/open-requests"),
    "readOpenRequests"
  ).mockResolvedValue(checks);
  const { items } = await fullPage();
  expect(items.some((i) => "ref" in i && i.ref === "fix:signed-out/line")).toBe(
    true
  );
  expect(
    items.filter((i) => "state" in i && i.state === "needs_you")
  ).toHaveLength(101);
});

// Regression case thread-page-builds-matters-twice (23 Dec 2026): the page built the whole book again for its icons, holding his dictation meanwhile.
it("thread-page-builds-matters-twice: a page takes its matters from the open requests' read, never a second one", async () => {
  const { readMatterBook } = await import("../../memory/matters/matters");
  // A blank line moves the looks' key, so an earlier test's kept looks never answer.
  appendFileSync(ICON_PICKS, "\n");
  await readLifeConversation();
  expect(readMatterBook).not.toHaveBeenCalled();
});

const deletionOf = (refs: string[]) => ({
  at: new Date().toISOString(),
  cuts: [],
  kind: "deleted" as const,
  oldHashes: [],
  refs,
  said: "0123456789abcdef",
  schemaVersion: 1 as const,
  shown: [],
  withSources: false as const,
});

/** The open requests' first read, with `act` landing just before it ends: what he does while a page is being read. */
const whileOpenRequestsAreRead = async (
  cards: OpenRequestForOwner[],
  act: () => unknown
) => {
  let isFirst = true;
  return spyOn(
    await import("../open-requests/open-requests"),
    "readOpenRequests"
  ).mockImplementation(async () => {
    if (isFirst) {
      isFirst = false;
      await act();
      return cards;
    }
    return [];
  });
};

// Regression case deleted-mid-read-still-sent (23 Dec 2026): a page held what it read before its waits, so a deletion landing in one still sent the words.
describe("deleted-mid-read-still-sent", () => {
  afterEach(() => rmSync(CORRECTIONS, { force: true }));

  it("an entry he deletes while its page is read is not on it, by thread or by push", async () => {
    entry("Where is the spare key?", []);
    await whileOpenRequestsAreRead([], () =>
      appendJsonl(CORRECTIONS, Correction, [deletionOf(["thread:1"])])
    );
    const page = JSON.stringify(await readLifeConversation());
    expect(page).not.toContain("spare key");
    rmSync(CORRECTIONS, { force: true });

    appendFileSync(ICON_PICKS, "\n");
    spyOn(
      await import("../../memory/matters/matters"),
      "readMatterBook"
    ).mockImplementationOnce(() => {
      appendJsonl(CORRECTIONS, Correction, [deletionOf(["thread:1"])]);
      return Promise.resolve([]);
    });
    const pushed = await readLifeConversation({ pushId: pushIdOf("thread:1") });
    expect(JSON.stringify(pushed)).not.toContain("spare key");
  });

  it("Life's own card read before his deletion is read again", async () => {
    const reads = await whileOpenRequestsAreRead(
      [check("voice:v1", "voice", null)],
      () => appendJsonl(CORRECTIONS, Correction, [deletionOf(["unit_a"])])
    );
    expect(JSON.stringify(await readLifeConversation())).not.toContain(
      "voice:v1"
    );
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("a your move card he ended leaves the page when he deletes it mid-read", async () => {
    const controls = await import("../../memory/matters/matter-controls");
    spies.push(spyOn(controls, "isMoveEndBack").mockReturnValue(true));
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: new Date().toISOString(),
        items: [],
        kind: "move-ended",
        matter: "matter_gate",
        ref: "move:matter_gate/step",
        schemaVersion: 1,
        steps: ["obs_gate"],
        title: "Fix the gate",
      },
    ]);
    expect(JSON.stringify(await readLifeConversation())).toContain(
      "Fix the gate"
    );
    await whileOpenRequestsAreRead([], () =>
      appendJsonl(CORRECTIONS, Correction, [deletionOf(["obs_gate"])])
    );
    expect(JSON.stringify(await readLifeConversation())).not.toContain(
      "Fix the gate"
    );
  });
});

// Regression case answered-mid-read (23 Dec 2026): the cards were read before the open ones, so one he answered meanwhile showed closed with no answer.
it("answered-mid-read: a card he answers and rates while the page is read shows closed, with his answer and his mark", async () => {
  const now = new Date(Date.now() - 3_600_000);
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      agent: "agt_0123456789ab",
      ask: "Pick a day for the plumber",
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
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
  for (const cards of [[], [check(id, "agent question", now.toISOString())]]) {
    await whileOpenRequestsAreRead(cards, async () => {
      if (cards.length === 0) {
        await answerSubmittedRequest(id, ["tue"], undefined, {
          now,
          via: "connector",
        });
        rateSubmittedRequest(id, "good", now);
      }
    });
    expect(await pageItemOf(id)).toMatchObject({
      isOpen: false,
      requestForOwner: {
        answer: { options: ["tue"] },
        rate: { mark: "good" },
      },
    });
  }
});

/** The open requests as the cards say when their read starts, `act` landing just before the first one ends. */
const whileCardsAreReadOpen = async (act: () => unknown) => {
  let isFirst = true;
  return spyOn(
    await import("../open-requests/open-requests"),
    "readOpenRequests"
  ).mockImplementation(async () => {
    const open = agentQuestionsNow()
      .filter((d) => d.state === "open")
      .map((d) => check(d.id, "agent question", d.at));
    if (isFirst) {
      isFirst = false;
      await act();
    }
    return open;
  });
};

/** A made-up card of `agent`, delivered, its draft into one group chat when `text` is given. */
const askedCard = async (agent: string, text?: string) => {
  const now = new Date();
  const draft = {
    channel: "whatsapp" as const,
    styleDigest: "none",
    text: text ?? "",
    to: "Climbing group",
  };
  const isDraft = text !== undefined;
  const { id } = await submitOwnerRequest(
    "agent_service",
    {
      agent,
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      ...(isDraft ? { draft } : {}),
      options: [
        {
          id: "send",
          label: "Send it",
          ...(isDraft ? { outgoing: true } : {}),
        },
        { id: "skip", label: "Skip" },
      ],
      question: "Send this?",
      title: "Reply to the group",
    },
    now,
    () => Promise.resolve({ ...draft, chat: "120363@g.us" })
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, now);
  return id;
};

// Regression case opened-mid-read-shows-closed (23 Dec 2026): only a deletion made the page read the open cards again.
describe("opened-mid-read-shows-closed", () => {
  const skip = (id: string) =>
    answerSubmittedRequest(id, ["skip"], undefined, { via: "connector" });

  it("a card released by his answer while the page is read shows open", async () => {
    const held = await askedCard("agt_0a0a", "See you at seven");
    const waiting = await askedCard("agt_0b0b", "See you at eight");
    expect(agentQuestionsNow().find((d) => d.id === waiting)?.state).toBe(
      "waiting"
    );
    await whileCardsAreReadOpen(() => skip(held));
    expect(await pageItemOf(waiting)).toMatchObject({ isOpen: true });
  });

  it("a card whose answer he undoes while the page is read shows open", async () => {
    const id = await askedCard("agt_0a0a");
    await skip(id);
    await whileCardsAreReadOpen(() => withdrawAnswer(id));
    expect(await pageItemOf(id)).toMatchObject({ isOpen: true });
  });
});

// Regression case thread-never-unchanged (23 Dec 2026): each read stamped an undated request with its own instant, so his phone took the whole page every time.
it("an undated request leaves the version alone: a later read with nothing new is unchanged", async () => {
  const open = spyOn(
    await import("../open-requests/open-requests"),
    "readOpenRequests"
  );
  const undated = [
    check("voice:v1", "voice", null),
    check("move:m1/step", "your move", null),
  ];
  open.mockResolvedValue(undated);
  const first = (await readLifeConversation()) as { version: string };
  await Bun.sleep(5);
  expect(await readLifeConversation({ ifNot: first.version })).toEqual({
    unchanged: true,
    version: first.version,
  });
  open.mockResolvedValue([...undated, check("voice:v2", "voice", null)]);
  expect(
    await readLifeConversation({ ifNot: first.version })
  ).not.toHaveProperty("unchanged");
});

it("a card carries its matters' icons for the row's face; a matter with none stays as it was", () => {
  const looks = new Map([
    [
      "matter_leak",
      { icon: "water", status: "moving" as const, title: "Fix the leak" },
    ],
    ["matter_vague", { status: "moving" as const, title: "Flat" }],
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
    await import("../open-requests/open-requests"),
    "readOpenRequests"
  ).mockResolvedValue([
    {
      ...shownCardOf(agentQuestionCheckOf(asked, { statuses: {} })),
      confirm: [],
      matter: null,
      isWaitingOnOwner: true,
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
      JSON.stringify({ ...first, version: "fixed" }, (key, value: unknown) =>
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

describe("said aloud", () => {
  const REF = "msg:told-life|told-life:2026-10-14T09:00:00.000Z";
  const WORDS = "Kit is allergic to nuts";
  const isSaidAloud = (over: {
    askKey?: string;
    ref?: string;
    wakeStart?: string;
    words: string;
  }) => {
    db.run("delete from thread_entry");
    entry(over.words, []);
    db.run("update thread_entry set ask_key = ?, wake_start = ?, acts = ?", [
      over.askKey ?? null,
      over.wakeStart ?? null,
      JSON.stringify([
        { kind: "done", ref: over.ref ?? REF, savedWords: WORDS },
      ]),
    ]);
    return deletionThreadReads.saidAloud(REF, WORDS);
  };
  const askKey = "entry_0123456789ab";
  const wakeStart = "2026-10-14T09:00:00.000Z";
  const words = `Remember that ${WORDS}.`;

  it("saved-line-said-aloud: only for an ask he spoke whose own words hold the line", () => {
    expect(isSaidAloud({ askKey, words })).toBe(true);
    // The line was saved from a quote that stops mid-word.
    expect(isSaidAloud({ askKey, words: `${WORDS}hells.` })).toBe(true);
    // Sent from the "Hey Life" bubble: its wake alone says he spoke.
    expect(isSaidAloud({ askKey: crypto.randomUUID(), wakeStart, words })).toBe(
      true
    );
    expect(isSaidAloud({ askKey: crypto.randomUUID(), words })).toBe(false);
    // Typed first, then "Hey Life, remember that": the recording does not hold it.
    expect(isSaidAloud({ askKey, words: "Remember that" })).toBe(false);
    expect(isSaidAloud({ askKey, ref: "ins_000000000001", words })).toBe(false);
  });

  it("saved-line-ref-is-no-text: a day alone, or another ref on a receipt, takes no entry; the line's own ref names it", () => {
    isSaidAloud({ words });
    expect(
      deletionThreadReads.holding(copyMatchOf(["2026-10-14"], ["msg:x|1"]))
    ).toEqual([]);
    expect(deletionThreadReads.holding(copyMatchOf([], [REF]))).toHaveLength(1);
    isSaidAloud({ ref: "matter_000000000001", words });
    expect(
      deletionThreadReads.holding(copyMatchOf([], ["matter_000000000001"]))
    ).toEqual([]);
  });
});

// Regression case agent-page-was-940k (#3522): an agent's first page of a busy 3 days came back whole, about 940,000
// characters.
it("agent-page-was-940k: an agent's page is bounded, and what it left out is one page back or counted", async () => {
  const answer = "A made-up line about the garden fence. ".repeat(60);
  const start = Date.now() - 3 * 3_600_000;
  for (let i = 0; i < 200; i += 1) {
    const at = new Date(start + i * 1000).toISOString();
    db.run(
      "insert into thread_entry (asked_at, words, answer, refs, answered_at) values (?, ?, ?, '[]', ?)",
      [at, `Ask number ${i}`, answer, at]
    );
  }
  const checks = Array.from({ length: 150 }, (_, i) =>
    Object.assign(check(`name:p${i}`, "name", null), {
      context: "Why Life asks this made-up thing. ".repeat(40),
    })
  );
  spyOn(
    await import("../open-requests/open-requests"),
    "readOpenRequests"
  ).mockResolvedValue(checks);

  const whole = await readLifeConversation();
  if (!("deleted" in whole)) {
    throw new Error("no page");
  }
  expect(JSON.stringify(whole).length).toBeGreaterThan(700_000);

  const page = agentPageOf(whole);
  if (!("deleted" in page)) {
    throw new Error("no page");
  }
  expect(JSON.stringify(page).length).toBeLessThan(AGENT_PAGE_CHARS * 1.1);
  const entriesOn = (p: typeof whole) =>
    p.items.flatMap((i) => (i.kind === "entry" ? [i.id] : []));
  const shown = entriesOn(page);
  expect(shown.at(-1)).toBe(200);
  expect(page.openRequestsLeftOut).toBe(
    150 - page.items.filter((i) => i.kind === "ask").length
  );
  const older = await readLifeConversation({
    before: z.string().parse(page.earlier),
  });
  if (!("deleted" in older)) {
    throw new Error("no page");
  }
  // Nothing falls between the pages.
  expect(entriesOn(older).at(-1)).toBe(Math.min(...shown) - 1);

  // Through the tool: the bound is an agent's and any other app's, never his phone's.
  const lengthFor = async (claims: Record<string, unknown>) =>
    JSON.stringify(
      (
        await rpc(await token(claims), "tools/call", {
          arguments: {},
          name: "read_life_conversation",
        })
      ).json
    ).length;
  expect(await lengthFor({ agent: undefined, phone: true })).toBeGreaterThan(
    700_000
  );
  expect(await lengthFor({ agent: undefined })).toBeLessThan(
    AGENT_PAGE_CHARS * 1.5
  );
  expect(await lengthFor({})).toBeLessThan(AGENT_PAGE_CHARS * 1.5);

  // conversation-pages-lose-nothing: the main session's reads keep each page within their budget, and paging back by
  // `earlier` meets every entry once, the newest first.
  const reads = createMcpHandler(
    () => buildServer("reads", { isMainSession: true }).mcp
  );
  const met: number[] = [];
  let before: string | null = null;
  do {
    const res = await reads.fetch(
      new Request("http://127.0.0.1/reads", {
        body: JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method: "tools/call",
          params: {
            arguments: before === null ? {} : { before },
            name: "read_life_conversation",
          },
        }),
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        method: "POST",
      })
    );
    const line = (await res.text())
      .split("\n")
      .find((l) => l.startsWith("data:"));
    const text =
      z
        .object({
          result: z.object({
            content: z.array(z.object({ text: z.string() })),
          }),
        })
        .parse(JSON.parse(line?.slice(5) ?? "{}")).result.content[0]?.text ??
      "";
    expect(text.length).toBeLessThanOrEqual(30_000);
    const body = z
      .looseObject({
        cut: z.unknown().optional(),
        earlier: z.string().nullable(),
        items: z.array(
          z.looseObject({ id: z.number().optional(), kind: z.string() })
        ),
      })
      .parse(
        JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1))
      );
    expect(body.cut).toBeUndefined();
    met.unshift(
      ...body.items.flatMap((i) => (i.kind === "entry" ? [i.id ?? 0] : []))
    );
    ({ earlier: before } = body);
  } while (before !== null && met[0] !== 1 && met.length < 400);
  expect(met).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
});

it("agent-page-skips-no-entry: a cut among older cards stays above the oldest entry here while more entries wait", () => {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
  const cards = Array.from({ length: 40 }, (_, i) => ({
    at: at(i),
    context: "A made-up closed card. ".repeat(200),
    kind: "ask",
    ref: `dec_${i}`,
  }));
  const entries = Array.from({ length: 200 }, (_, i) => ({
    at: at(1000 + i),
    id: 101 + i,
    kind: "entry",
  }));
  const whole: Parameters<typeof agentPageOf>[0] = {
    earlier: null,
    items: [...cards, ...entries],
    nextEntries: { before: at(1000), beforeId: 101 },
  };
  const page = agentPageOf(whole);
  // Entries 1 to 100 lie just before it, so the next page finds them.
  expect(page.earlier).toBe(at(1000));
  expect(page.nextEntries).toBeUndefined();
  expect(page.items).toHaveLength(200);
});

it("host-update-wire-field: exposes hostUpdate target on host_update entries while keeping markdown fallback", async () => {
  db.run("delete from thread_entry");
  const now = new Date(clock().getTime() - 1000).toISOString();
  db.run(
    "insert into thread_entry (ask_key, asked_at, words, answered_at, answer, refs, acts, reactions) values (?, ?, null, ?, ?, '[]', '[]', '[]')",
    [
      "host_update:1.2.0",
      now,
      now,
      "Life 1.2.0 is ready for your computer. [See what's new](life://open?screen=settings/computer/updates)",
    ]
  );
  const wire = z.object({
    items: z.array(
      z.object({
        answer: z.string().nullable().optional(),
        hostUpdate: z.object({ target: z.string() }).optional(),
        kind: z.string(),
      })
    ),
  });
  const parsed = wire.parse(await readLifeConversation());
  const item = parsed.items.find((i) => i.kind === "entry");
  expect(item).toMatchObject({
    answer:
      "Life 1.2.0 is ready for your computer. [See what's new](life://open?screen=settings/computer/updates)",
    hostUpdate: { target: "1.2.0" },
    kind: "entry",
  });
});

it("partial stop exposes stopped on closed root and remainderOf on open remainder card", async () => {
  const { OWNER_REQUESTS_VERSION, SubmittedRequestEvent } =
    await import("../../memory/owner-requests/submitted-request-events");
  const at = new Date(clock().getTime() - 10_000);
  const now = at.toISOString();
  const rootId = "dec_00000000009a";
  const remId = "dec_00000000009b";
  const deadline = new Date(clock().getTime() + 2 * 86_400_000).toISOString();
  const options = [
    { id: "send", label: "Send", outgoing: true },
    { id: "wait", label: "Later" },
  ];
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    SubmittedRequestEvent.parse({
      agent: "agt_a",
      asker: "agent_service",
      assignment: "asg_a",
      at: now,
      context: "Reply to Lena about Sunday.",
      deadline,
      draft: {
        bubbles: [
          "Hey! It was so good to see you on Sunday.",
          "I'll send the lake photos tonight.",
          "Are you free next Saturday for dinner?",
          "We could try the new place by the canal.",
        ],
        channel: "whatsapp",
        to: "Lena",
      },
      id: rootId,
      kind: "asked",
      onSilence: null,
      options,
      question: "Send Lena the message?",
      schemaVersion: OWNER_REQUESTS_VERSION,
      title: "Reply to Lena about Sunday",
    }),
  ]);
  recordDelivered(rootId, { rules: ["good moment"], verdict: "deliver" }, at);
  await answerSubmittedRequest(rootId, ["send"], undefined, {
    now: at,
    via: "connector",
  });
  const stoppedAt = new Date(at.getTime() + 2000).toISOString();
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    SubmittedRequestEvent.parse({
      at: stoppedAt,
      error: "2 of 4 sent. Lena wrote since.",
      eventId: "ev_2",
      id: rootId,
      kind: "send-failed",
      schemaVersion: OWNER_REQUESTS_VERSION,
      stopped: { of: 4, sent: 2, why: "Lena wrote since" },
    }),
    SubmittedRequestEvent.parse({
      agent: "agt_a",
      asker: "agent_service",
      assignment: "asg_a",
      at: stoppedAt,
      context: "Reply to Lena about Sunday.",
      deadline,
      draft: {
        bubbles: [
          "Are you free next Saturday for dinner?",
          "We could try the new place by the canal.",
        ],
        channel: "whatsapp",
        to: "Lena",
      },
      id: remId,
      kind: "asked",
      onSilence: null,
      options,
      question: "Send Lena the message?",
      remainderOf: rootId,
      schemaVersion: OWNER_REQUESTS_VERSION,
      title: "Reply to Lena about Sunday",
    }),
    SubmittedRequestEvent.parse({
      at: stoppedAt,
      id: remId,
      kind: "delivered",
      rules: ["remainder"],
      schemaVersion: OWNER_REQUESTS_VERSION,
      silent: true,
      verdict: "deliver",
    }),
  ]);
  spyOn(
    await import("../open-requests/open-requests"),
    "readOpenRequests"
  ).mockRestore();

  const page = await fullPage();
  const rootItem = page.items.find((i) => i.kind === "ask" && i.ref === rootId);
  const remItem = page.items.find((i) => i.kind === "ask" && i.ref === remId);
  expect(rootItem).toMatchObject({
    isOpen: false,
    ref: rootId,
    requestForOwner: {
      stopped: { of: 4, sent: 2, why: "Lena wrote since" },
    },
  });
  expect(remItem).toMatchObject({
    isOpen: true,
    ref: remId,
    requestForOwner: {
      remainderOf: rootId,
    },
  });
});

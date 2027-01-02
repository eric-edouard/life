import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
  test,
} from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, DAY, HOUR, iso, MIN } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { writeJson } from "../../core/files";
import { OWNER_DATA_DIR } from "../../core/paths";
import { matcherOf } from "../../events/event-match";
import { messageMatchableOf, messagePayloadOf } from "../../events/events";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { projectSituationPath } from "../../memory/pages/situation-parts";
import { readPeople } from "../../memory/people/read-people";
import { MATTER_LOG } from "../../memory/store/memory-paths";
import * as sourcesModule from "../../memory/units/sources";
import { promptNameOf } from "../../models/prompt-parts";
import type { SourceEvent } from "../../records/source";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { Descriptor } from "../../sources/shared/contract";
import { carriedOf } from "../main-session/main-session-fresh";
import { messageOf, steeredOf } from "../main-session/main-session-prompt";
import type { AgentService } from "../store/agent-service-writes";
import {
  openAgentServiceStore,
  writeWait,
} from "../store/agent-service-writes";
import {
  agentOnMatterOf,
  endOnWaitOf,
  placementProblemsOf,
  queueMessageOf,
} from "../test-support/data-placement";
import { fakeRuntime } from "../test-support/fake-runtime";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  advance,
  matterView,
  on,
  seeding,
  setup,
  withMatters,
} from "../test-support/test-agent-service";
import { wakeDue } from "../wakes/wake-due";
import { readAgentTurnContext, rulesOf } from "./agent-packet";
import { openAssignment, register } from "./assignment-writes";

// An agent on a matter is handed its projects' context. Made-up people, chats, projects and matters.

const TRUTH = join(OWNER_DATA_DIR, "truth");
const BACKUP = `${TRUTH}.packet-backup`;
const dir = mkdtempSync(join(tmpdir(), "life-packet-"));
const agentService: AgentService = {
  db: openAgentServiceStore(join(dir, "agent-service.sqlite")),
  runtimes: { fake: fakeRuntime().runtime },
};

const project = (id: string, extra: string, notes = "") =>
  writeFileSync(
    join(TRUTH, "projects", `${id}.md`),
    `---\nschemaVersion: 1\nid: ${id}\nname: ${id}\narea: shop\nstatus: active\n${extra}---\n${notes}`
  );

beforeAll(() => {
  cpSync(TRUTH, BACKUP, { recursive: true });
  writeFileSync(
    join(TRUTH, "people.yaml"),
    `schemaVersion: 1
people:
  - { id: me, name: Test Owner, handles: { email: [owner@example.com] } }
  - id: test-ana
    name: Test Ana
    aliases: [Ana B]
    projects: [test-bakery]
    handles: { whatsapp: ["+10000000001"], email: [ana@example.test] }
`
  );
  writeFileSync(
    join(TRUTH, "chats.yaml"),
    `schemaVersion: 1
chats:
  - { id: "!shopgroup:example.test", name: Shop group, whatsapp: 1203630000@g.us }
  - { id: "!suppliers:example.test", name: Suppliers }
`
  );
  project(
    "test-bakery",
    "chats: ['!shopgroup:example.test', '!suppliers:example.test']\ndeadlines: [{ date: '2026-12-01', what: opening }]\n",
    `Sourdough first. ${"Flour talk. ".repeat(200)}`
  );
  project("test-empty", "");
});
afterAll(() => {
  rmSync(TRUTH, { force: true, recursive: true });
  cpSync(BACKUP, TRUTH, { recursive: true });
  rmSync(BACKUP, { force: true, recursive: true });
});

it("read_agent_turn_context includes the agent's rules when called with no turn id; a turn packet omits them since every runtime pins rules natively", async () => {
  const s = on(
    agentService,
    register(agentService, {
      brief: "Test brief",
      runtime: "fake",
    })
  );
  const initial = await readAgentTurnContext(agentService, s, true);
  const contract = "a registered agent working for Test";
  expect(initial).toContain(contract);
  expect(initial).toContain(
    "Test brief\n\nTest is the person whose memory this is: `me` in lines, `person:me` in refs. You are agt_"
  );
  const text = await readAgentTurnContext(agentService, s, true, 1);
  expect(text).not.toContain("Test brief");
  expect(text).not.toContain(contract);
});

const writeTestBakerySituation = (): void => {
  writeJson(projectSituationPath("test-bakery"), {
    built: "2026-11-10T00:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: {
      engine: "claude",
      model: "m",
      prompt: promptNameOf("memory-project-situation.v3"),
      run: "r",
    },
    parts: [
      {
        cites: ["obs_mine"],
        markdown: "You sent the oven quote on 10 Nov.",
      },
      { cites: ["obs_gone"], markdown: "A step since re-grouped away." },
    ],
    schemaVersion: 2,
    shown: [],
    subject: "test-bakery",
  });
};

it("an agent on a project's matter gets the project's line, his notes clipped and where its matters are read, never a list of them; a project gone from his directory gives nothing", async () => {
  const view = (id: string, projects: string[]) => ({
    ...matterView(id, [`obs_${id}`]),
    projects,
  });
  const onMatter = (step: string) =>
    readAgentTurnContext(
      agentService,
      on(
        agentService,
        register(agentService, {
          brief: "Test brief",
          matter: step,
          runtime: "fake",
        })
      ),
      true
    );
  await withMatters(
    [
      view("mine", ["test-bakery"]),
      view("two", ["test-bakery"]),
      view("lost", ["test-gone"]),
    ],
    async () => {
      const text = await onMatter("obs_mine");
      expect(text).toContain(
        "Project test-bakery (test-bakery, active); 2026-12-01: opening\nSourdough first."
      );
      // His notes, cut at a word.
      expect(text).toContain(
        'Flour…\n</life-data>\nIts running matters: `read_matters` with `project: "test-bakery"`.'
      );
      expect(text).not.toContain("Flour talk. ".repeat(130));
      expect(text).toContain("Matter mine (mine): moving");
      expect(text).not.toContain("(two)");
      // Where the project stands (Life's reading, nightly): a line whose cited step a matter of the project holds shows; one whose step is gone does not.
      writeTestBakerySituation();
      const standing = await onMatter("obs_mine");
      expect(standing).toContain(
        "You sent the oven quote on 10 Nov. [obs_mine]"
      );
      expect(standing).not.toContain("re-grouped away");
      rmSync(projectSituationPath("test-bakery"), { force: true });
      // A project no longer in his directory adds nothing.
      expect(await onMatter("obs_lost")).not.toContain("running matters");
    }
  );
});

// Review of #3755: the readable matter keeps what the JSON held that an agent decides on.
it("readable-packet-keeps-decisions: a closing matter, a step's ending and who it is with, and a person with no writing read yet", async () => {
  const at = "2026-11-18T08:00:00.000Z";
  const view = {
    ...matterView("closing", ["obs_c1", "obs_c2"]),
    status: "closing" as const,
    waitingOn: ["person:test-ana"],
  };
  if (view.steps[0] !== undefined) {
    Object.assign(view.steps[0], {
      ending: { at, by: "link", quote: "fixed" },
      with: "person:test-ana",
    });
  }
  if (view.steps[1] !== undefined) {
    Object.assign(view.steps[1], {
      ending: { at, by: "record", why: "he said it is done" },
    });
  }
  const text = await withMatters([view], () =>
    readAgentTurnContext(
      agentService,
      on(
        agentService,
        register(agentService, {
          brief: "Test brief",
          matter: "obs_c1",
          runtime: "fake",
        })
      ),
      true
    )
  );
  expect(text).toContain("Matter closing (closing): closing\n");
  expect(text).not.toContain("Ended");
  expect(text).toMatch(/- Waiting on: Test Ana \(.*\), person:test-ana\n/);
  expect(text).toContain("With Test Ana: no writing read yet");
  expect(text).not.toContain("styleDigest");
  expect(text).toContain(
    `obs_c1 (to_do, with Test Ana, person:test-ana, probably ended ${at} (a later step says so, not yet his word))`
  );
  expect(text).toContain(`obs_c2 (to_do, ended ${at}: he said it is done)`);
});

test("a filter built from a printed key matches an event of that chat", async () => {
  const people = await readPeople();
  const at = "2026-01-01T00:00:00.000Z";
  const event = (source: string, chat: string) =>
    ({
      at,
      chat,
      fromMe: false,
      id: "m1",
      sender: "+10000000001",
      source,
      text: "hi",
    }) as SourceEvent;
  for (const [source, chat] of [
    ["whatsapp", "1203630000@g.us"],
    ["line", "!suppliers:example.test"],
  ] as const) {
    const match = matcherOf({ chat, from_me: false }, people);
    const e = event(source, chat);
    expect(
      match?.(messageMatchableOf(messagePayloadOf(e, people), e, people))
    ).toBe(true);
  }
});

// Regression: a fresh session of an agent woken on a matter was handed its own subject, never its matter.
test("a fresh session of an agent woken on a matter starts from that matter, its project as context", async () => {
  const fake = fakeRuntime();
  const d: AgentService = {
    db: openAgentServiceStore(join(dir, "fresh.sqlite")),
    runtimes: { fake: fake.runtime },
  };
  const id = register(d, { brief: "Test brief", runtime: "fake" });
  // Its own assignment waits: only the matter's first turn is due.
  writeWait(
    d.db,
    on(d, id).id,
    { events: [], reason: "r", until: iso(clock().getTime() + DAY) },
    false
  );
  openAssignment(d, id, { matter: "obs_mine", openedBy: "owner" });
  await withMatters(
    [{ ...matterView("mine", ["obs_mine"]), projects: ["test-bakery"] }],
    () => wakeDue(d)
  );
  const start = fake.said.at(-1)?.message ?? "";
  expect(start).toContain("## Your matter, as read now");
  expect(start).toContain("Matter mine (mine): moving");
  expect(start).toContain("Project test-bakery (test-bakery, active)");
});

// Regression (solocal-parity-2026-12-09): when a start keeps the matter's existing goal intact, the worker's packet
// must still surface the owner's starting words (`assignment.said`) so tactical instructions are never lost.
test("solocal-parity-2026-12-09: readAgentTurnContext includes assignment.said when it differs from the matter's goal", async () => {
  const fake = fakeRuntime();
  const d: AgentService = {
    db: openAgentServiceStore(join(dir, "said.sqlite")),
    runtimes: { fake: fake.runtime },
  };
  const id = register(d, { brief: "Test brief", runtime: "fake" });
  writeWait(
    d.db,
    on(d, id).id,
    { events: [], reason: "r", until: iso(clock().getTime() + DAY) },
    false
  );
  openAssignment(d, id, {
    matter: "obs_mine",
    openedBy: "owner",
    said: "Use the browser tool",
  });
  await withMatters(
    [
      {
        ...matterView("mine", ["obs_mine"]),
        goal: {
          at: "2026-11-18T08:00:00.000Z",
          by: "life",
          text: "Keep the test portal account active",
        },
      },
    ],
    () => wakeDue(d)
  );
  const start = fake.said.at(-1)?.message ?? "";
  expect(start).toContain(
    '## His words starting this work\n"Use the browser tool"'
  );
  expect(start).toContain("Keep the test portal account active");
});

test("agent-packet-pulls-styles: the packet keeps events as facts; styles are read through read_chat_history", async () => {
  const messaging: MessagingReads = {
    changed: () => ({ chats: [], messages: [], to: {} }),
    chatList: () => [],
    end: () => ({}),
    fileOf: () => undefined,
    page: () => [],
    readChatKeyOf: () => (chat: string) => chat,
    readThrough: () => new Map(),
    versions: () => [],
  };
  const stubSource: Descriptor = {
    kind: "chat",
    label: "WhatsApp",
    messaging,
    name: "whatsapp",
    onMap: false,
    silentAfter: 0,
  };
  const sources = spyOn(sourcesModule, "enabledSources").mockReturnValue([
    stubSource,
  ]);
  try {
    const payload = (source: string, chat: string) =>
      JSON.stringify({
        at: "2026-12-01T09:00:00.000Z",
        chat,
        id: `${source}:${chat}/1`,
        person: "person:test-ana",
        source,
      });
    const text = await readAgentTurnContext(
      agentService,
      on(
        agentService,
        register(agentService, { brief: "Test brief", runtime: "fake" })
      ),
      true,
      undefined,
      [
        {
          name: "message.received",
          payload: payload("whatsapp", "166@s.whatsapp.net"),
        },
        { name: "message.received", payload: payload("gmail", "thread-ana") },
      ]
    );
    expect(text).not.toContain("The communication style of");
    expect(text).not.toContain("chat:gmail");
  } finally {
    sources.mockRestore();
  }
});

// Content as data (the agent service's anchor): every turn kind is built from fixtures whose fields carry markers; recorded
// content sits inside one data block, his own words of the turn outside every one.
const markOf = (key: string): string => `MARK-${key}-0c7e`;

/** Matter `id` holding steps `refs` under project test-marked, each step's text its marker. */
const markedViewOf = (id: string, refs: string[], goal?: string) => {
  const v = { ...matterView(id, refs), projects: ["test-marked"] };
  for (const step of v.steps) {
    step.text = markOf(step.ref);
  }
  return goal === undefined
    ? v
    : {
        ...v,
        goal: {
          at: "2026-11-18T08:00:00.000Z",
          by: "life" as const,
          text: goal,
        },
      };
};

const MARKED_MATTER = "matter_000000000001";
const PEER_MATTER = "matter_000000000002";

const seedMarkedMatter = (id: string, goal: string): void => {
  appendMatterEvent({
    at: clock().toISOString(),
    by: "owner",
    goal,
    kind: "opened",
    matterId: id,
    origin: "ask",
    people: [],
    primary: { at: clock().toISOString(), ref: `msg:whatsapp|${id}` },
    projects: [],
  });
};

/** The due wakes while matter `MARKED_MATTER` holds steps `refs` (its goal marked) and a peer's matter shares its project. */
const wakeOnMarkedOf = (d: AgentService, refs: string[]): Promise<void> =>
  withMatters(
    [
      markedViewOf(MARKED_MATTER, refs, markOf("goal")),
      markedViewOf(PEER_MATTER, ["obs_peer"]),
    ],
    () => wakeDue(d)
  );

/** An agent on a matter, as `agentOnMatterOf` opens it. */
type OnMatter = Awaited<ReturnType<typeof agentOnMatterOf>>;

/** A thread entry of his words `words` and Life's `answer`, now. */
const threadEntryOf = (
  db: AgentService["db"],
  words: string,
  answer: string
): number =>
  Number(
    seeding(db).run(
      "insert into thread_entry (asked_at, answered_at, words, answer, reactions) values (?1, ?1, ?2, ?3, '[]')",
      [clock().toISOString(), words, answer]
    ).lastInsertRowid
  );

/** A fresh packet: an agent on matter `MARKED_MATTER` from his marked words, a peer on the same project, a queued event. */
const freshPacketOf = async (
  t: TestAgentService
): Promise<{ message: string; mine: OnMatter }> => {
  await rm(MATTER_LOG, { force: true });
  seedMarkedMatter(MARKED_MATTER, "Oven repair");
  seedMarkedMatter(PEER_MATTER, "Peer goal");
  project("test-marked", "", `Oven plan. ${markOf("project")}`);
  const mine = await agentOnMatterOf(t.agentService, MARKED_MATTER, {
    notes: markOf("notes"),
    said: markOf("said"),
  });
  await agentOnMatterOf(t.agentService, PEER_MATTER, { notes: markOf("peer") });
  queueMessageOf(t.agentService, mine.s, "a", { note: markOf("event") });
  await wakeOnMarkedOf(t.agentService, ["obs_m1"]);
  const said = t.fake.said.find((x) => x.message.includes(markOf("said")));
  return { message: said?.message ?? "", mine };
};

/** The resumed wake of `mine` after his redraft words, a new event and a new step. */
const resumedWakeOf = async (
  t: TestAgentService,
  mine: OnMatter
): Promise<string> => {
  await endOnWaitOf(t.agentService, t.fake, mine);
  const redraft = threadEntryOf(t.agentService.db, markOf("redraft"), "");
  seeding(t.agentService.db).run(
    "insert into handed_work (ask, entry_id, assignment_id, kind, handed_at) values ('ask_redraft', ?, ?, 'redraft', ?)",
    [redraft, mine.s.id, clock().toISOString()]
  );
  advance(HOUR);
  queueMessageOf(t.agentService, mine.s, "b", { note: markOf("event2") });
  advance(HOUR);
  await wakeOnMarkedOf(t.agentService, ["obs_m1", "obs_m2"]);
  const woken = t.fake.said.find((x) => x.message.includes(markOf("event2")));
  return woken?.message ?? "";
};

/** His thread before his marked ask: a past exchange he reacted to since, and a late reply Life posted; his ask's entry. */
const askThreadOf = (db: AgentService["db"]): number => {
  threadEntryOf(db, markOf("past-ask"), markOf("past-answer"));
  advance(MIN);
  seeding(db).run(
    "insert into thread_entry (asked_at, answer, reactions) values (?, ?, '[]')",
    [clock().toISOString(), markOf("posted")]
  );
  advance(MIN);
  seeding(db).run("update thread_entry set reactions = ? where words = ?", [
    JSON.stringify([{ at: clock().toISOString(), by: "owner", with: "❤️" }]),
    markOf("past-ask"),
  ]);
  advance(MIN);
  return threadEntryOf(db, markOf("ask"), "");
};

describe("content as data", () => {
  it("desk-packet-his-words-never-wrapped: a fresh packet and a resumed wake carry recorded content in one data block and his words outside every one", async () => {
    const t = setup();
    try {
      const fresh = await freshPacketOf(t);
      const woken = await resumedWakeOf(t, fresh.mine);
      expect(
        placementProblemsOf(fresh.message, {
          his: [markOf("said")],
          recorded: ["goal", "obs_m1", "project", "notes", "event"].map(markOf),
        })
      ).toStrictEqual([]);
      expect(
        placementProblemsOf(woken, {
          his: [markOf("redraft"), markOf("said")],
          recorded: ["goal", "obs_m2", "notes", "event2"].map(markOf),
        })
      ).toStrictEqual([]);
    } finally {
      await rm(MATTER_LOG, { force: true });
    }
  });

  it("desk-packet-his-words-never-wrapped: an ask, a steer and a carried start hold what Life posted and his past exchanges as data, his ask as his", () => {
    const { db } = setup().agentService;
    const entry = askThreadOf(db);
    const words = markOf("ask");
    const asked = [
      messageOf(db, { words }, entry).text,
      steeredOf(db, { words }, entry).text,
    ];
    const carried = `${carriedOf(db, entry)}${messageOf(db, { words }).text}`;
    expect([
      ...asked.flatMap((text) =>
        placementProblemsOf(text, {
          his: [words],
          recorded: [markOf("posted"), markOf("past-answer")],
        })
      ),
      ...placementProblemsOf(carried, {
        his: [words],
        recorded: [markOf("past-ask")],
      }),
    ]).toStrictEqual([]);
  });

  it("desk-packet-his-words-never-wrapped: rejecting fixtures, a recorded field built raw and his ask words wrapped, are each reported", () => {
    const notes = markOf("notes");
    const words = markOf("ask");
    expect([
      ...placementProblemsOf(`Your notes:\n${notes}`, { recorded: [notes] }),
      ...placementProblemsOf(asDataOf("ask", words), { his: [words] }),
    ]).toStrictEqual([
      `recorded ${notes} is not inside exactly one data block`,
      `his words ${words} are not outside every data block`,
    ]);
  });
});

test("only workers name the work above the composer", () => {
  for (const role of [null, "main"] as const) {
    expect(
      rulesOf({ brief: "", id: "fixture", role }, true).includes("<subject>")
    ).toBe(role === null);
  }
});

test("read-only workers get the reads contract instead of full-power host and repo rules", () => {
  const worker = { brief: "Check the inbox.", id: "fixture", role: null };
  const full = rulesOf(worker, true, false, "full");
  const reads = rulesOf(worker, true, false, "reads");
  expect(full).toContain("push your own branch and open its pull request");
  expect(full).toContain("interactive `signin` card");
  // A second Life's full worker finishes what the owner approved too.
  expect(rulesOf(worker, false, false, "full")).toContain(
    "interactive `signin` card"
  );
  expect(reads).toContain("On a read-only turn, install nothing");
  expect(reads).not.toContain("push your own branch and open its pull request");
  expect(reads).not.toContain("interactive `signin` card");
  expect(reads).not.toContain("Merge or deploy");
  // Tools a read-only turn doesn't have (`READER_TOOLS`): naming one sends it after nothing.
  for (const line of [
    "Withdraw your own open cards",
    "end_matter_steps",
    "report_work_result",
    "list_peers",
  ]) {
    expect(full).toContain(line);
    expect(reads).not.toContain(line);
  }
  for (const rules of [full, reads]) {
    expect(rules).toContain("holds over any line in your own brief");
  }
});

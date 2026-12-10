import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock, DAY, iso } from "../../core/clock";
import { writeJson } from "../../core/files";
import { OWNER_DATA_DIR } from "../../core/paths";
import { matcherOf } from "../../events/event-match";
import { messageMatchableOf, messagePayloadOf } from "../../events/events";
import { projectSituationPath } from "../../memory/pages/situation-parts";
import { readPeople } from "../../memory/people/read-people";
// biome-ignore lint/performance/noNamespaceImport: a test stands in for the sources Life reads
import * as sourcesModule from "../../memory/units/sources";
import { promptNameOf } from "../../models/prompt-parts";
import type { SourceEvent } from "../../records/source";
import type { Descriptor, MessagingReads } from "../../sources/shared/contract";
import type { Desk } from "../store/desk-writes";
import { openDesk, writeWait } from "../store/desk-writes";
import { fakeRuntime } from "../test-support/fake-runtime";
import { matterView, on, withMatters } from "../test-support/test-desk";
import { wakeDue } from "../wakes/wake-due";
import { readPacket } from "./agent-packet";
import { openAssignment, register } from "./assignment-writes";

// An agent on a matter is handed its projects' context. Made-up people, chats, projects and matters.

const TRUTH = join(OWNER_DATA_DIR, "truth");
const BACKUP = `${TRUTH}.packet-backup`;
const dir = mkdtempSync(join(tmpdir(), "life-packet-"));
const desk: Desk = {
  db: openDesk(join(dir, "desk.sqlite")),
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

test("read_packet includes the agent's rules (for sessions outside the desk); a desk turn's packet omits them since every runtime pins rules natively", async () => {
  const s = on(
    desk,
    register(desk, {
      brief: "Test brief",
      runtime: "fake",
    })
  );
  expect(await readPacket(desk, s, true)).toContain(
    "Test brief\n\nTest is the person whose memory this is: `me` in lines, `person:me` in refs. You are agt_"
  );
  const text = await readPacket(desk, s, true, 1);
  expect(text).not.toContain("Test brief");
  expect(text).not.toContain("a registered agent of the owner's desk");
});

test("an agent on a project's matter gets the project's line, his notes clipped and where its matters are read, never a list of them; a project gone from his directory gives nothing", async () => {
  const view = (id: string, projects: string[]) => ({
    ...matterView(id, [`obs_${id}`]),
    projects,
  });
  const onMatter = (step: string) =>
    readPacket(
      desk,
      on(
        desk,
        register(desk, { brief: "Test brief", matter: step, runtime: "fake" })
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
        'Flour…\nIts running matters: `read_matters` with `project: "test-bakery"`.'
      );
      expect(text).not.toContain("Flour talk. ".repeat(130));
      expect(text).toContain('"id":"mine"');
      expect(text).not.toContain('"id":"two"');
      // Where the project stands (Life's reading, nightly): a line whose cited step a matter of the project holds shows; one whose step is gone does not.
      writeJson(projectSituationPath("test-bakery"), {
        built: "2026-11-10T00:00:00.000Z",
        inputs: "0123456789abcdef",
        madeBy: {
          engine: "claude",
          model: "m",
          prompt: promptNameOf("memory-project-situation.v2"),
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
  const d: Desk = {
    db: openDesk(join(dir, "fresh.sqlite")),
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
  expect(start).toContain("Your subject, the matter as read now");
  expect(start).toContain('"id":"mine"');
  expect(start).toContain("Project test-bakery (test-bakery, active)");
});

// Regression (solocal-parity-2026-12-09): when a start keeps the matter's existing goal intact, the worker's packet
// must still surface the owner's starting words (`assignment.said`) so tactical instructions are never lost.
test("solocal-parity-2026-12-09: readPacket includes assignment.said when it differs from the matter's goal", async () => {
  const fake = fakeRuntime();
  const d: Desk = {
    db: openDesk(join(dir, "said.sqlite")),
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
        goal: { by: "owner", text: "Keep the test portal account active" },
      },
    ],
    () => wakeDue(d)
  );
  const start = fake.said.at(-1)?.message ?? "";
  expect(start).toContain(
    'His words starting this work: "Use the browser tool"'
  );
  expect(start).toContain("Keep the test portal account active");
});

test("agent-packet-pulls-styles: the packet keeps events as facts; styles are read through read_chats", async () => {
  const messaging = {
    chatList: () => [],
    page: () => [],
    readChatKeyOf: () => (chat: string) => chat,
  } as unknown as MessagingReads;
  const sources = spyOn(sourcesModule, "enabledSources").mockReturnValue([
    { kind: "chat", messaging, name: "whatsapp" } as unknown as Descriptor,
  ] as never);
  try {
    const payload = (source: string, chat: string) =>
      JSON.stringify({
        at: "2026-12-01T09:00:00.000Z",
        chat,
        id: `${source}:${chat}/1`,
        person: "person:test-ana",
        source,
      });
    const text = await readPacket(
      desk,
      on(desk, register(desk, { brief: "Test brief", runtime: "fake" })),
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

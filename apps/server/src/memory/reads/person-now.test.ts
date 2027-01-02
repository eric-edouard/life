import { Database } from "bun:sqlite";
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { writeJson } from "../../core/files";
import { OWNER_DATA_DIR } from "../../core/paths";
import { promptNameOf } from "../../models/prompt-parts";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import { fakeMessaging } from "../../test-data/messaging-fake";
import { madeBy, unit as unitFixture } from "../../test-data/record-fixtures";
import * as kept from "../identity/party";
import { OWNER } from "../identity/read-truth";
import { readPersonUnits } from "../people/person-units";
import { reachOf, readSeenAccounts } from "../people/reach";
import { PART_CHARS } from "../refs/read-part";
import { reindex } from "../search/index-writer";
import {
  EPISODES,
  INDEX,
  INFERRED,
  situationPath,
  UNITS,
} from "../store/memory-paths";
import * as sources from "../units/sources";
import { openById } from "./open-by-id";
import type { MatterRowNow, PersonRow } from "./person-now";
import {
  firstSentenceOf,
  knowsOf,
  peopleListOf,
  personNowOf,
  reachPageOf,
  rowOf,
} from "./person-now";
import { person } from "./read-person-page";

const PeopleListSchema = z.object({
  others: z.array(z.object({ ref: z.string() })).optional(),
  people: z.array(
    z.object({
      kind: z.string().optional(),
      needsYou: z.boolean().optional(),
      ref: z.string(),
    })
  ),
});
const RecordSchema = z.record(z.string(), z.unknown());
const LatestPartSchema = z.object({
  latest: z.array(
    z.object({
      at: z.string(),
      channel: z.string(),
      lines: z.array(z.unknown()),
      open: z.unknown().optional(),
    })
  ),
  nextBefore: z.string().optional(),
});
const CandidatesSchema = z.object({
  candidates: z.array(z.object({ ref: z.string() })),
  more: z.object({ candidates: z.number() }).optional(),
  now: z.object({ ref: z.string() }).optional(),
});
const EpisodesNowSchema = z.object({
  episodes: z.array(z.object({ titles: z.array(z.string()) })),
});
const ReachPageSchema = z.object({
  next: z.string().optional(),
  reach: z.array(
    z.object({
      accounts: z.array(z.object({ handle: z.string() })),
    })
  ),
});

// Made-up people, organizations and chats only (test-data/truth: Test Owner, Test Ana, Test Bakery).

afterEach(() => {
  rmSync(INDEX, { force: true });
  rmSync(UNITS, { force: true, recursive: true });
  rmSync(INFERRED, { force: true });
});

const party = (ref: string, name: string) => ({
  kind: "person" as const,
  name,
  ref,
});
const row = (ref: string, level?: PersonRow["level"], at?: string) => ({
  ...party(ref, ref.slice(7)),
  ...(typeof at === "string" && at !== "" ? { lastExchangeAt: at } : {}),
  ...(level ? { level } : {}),
  needsYou: false,
});
const matter = (n: number, over: Partial<MatterRowNow> = {}): MatterRowNow => ({
  id: `matter_${String(n).padStart(12, "0")}`,
  name: `Matter ${n}: ${"an errand with a long name ".repeat(4)}`,
  needsYou: false,
  pendingOwnerRequestCount: 0,
  people: { with: [party("person:ana", "Ana")] },
  status: "moving",
  ...over,
});

test("the list: by level, inner first, the unjudged after all four; inside a level the newest exchange first", () => {
  const list = peopleListOf([
    row("person:zed"),
    row("person:old", "faded", "2026-11-19T10:00:00.000Z"),
    row("person:bo", "regular", "2026-10-01T10:00:00.000Z"),
    row("person:cy", "regular", "2026-11-01T10:00:00.000Z"),
    row("person:ana", "inner"),
    row("person:dee", "acquaintance"),
  ]);
  expect(list.map((r) => r.ref.slice(7))).toEqual([
    "ana",
    "cy",
    "bo",
    "dee",
    "old",
    "zed",
  ]);
});

test("a row: the closer of its two levels, its last exchange, and needsYou from any of its running matters", () => {
  const standing = {
    lastExchangeAt: () => "2026-11-18T10:00:00.000Z",
    levelOf: () => ({ personal: "faded" as const, work: "regular" as const }),
  };
  const ana = party("person:ana", "Ana");
  const base = { ...ana, deepLink: "life://open?kind=person&ref=person%3Aana" };
  expect(rowOf(ana, standing, [matter(1)])).toEqual({
    ...base,
    lastExchangeAt: "2026-11-18T10:00:00.000Z",
    level: "regular",
    levels: { personal: "faded", work: "regular" },
    needsYou: false,
  });
  const two = [matter(1), matter(2, { needsYou: true })];
  expect(rowOf(ana, standing, two).needsYou).toBe(true);
  // A matter that needs him but is someone else's is not hers.
  expect(
    rowOf(ana, { lastExchangeAt: () => undefined, levelOf: () => undefined }, [
      matter(3, {
        needsYou: true,
        people: { owedTo: [party("person:bo", "Bo")] },
      }),
    ])
  ).toEqual({ ...base, needsYou: false });
});

test("`now` holds under PART_CHARS with hundreds of open matters, the top-ranked first, and counts the rest; a long situation is whole and takes none of their room", () => {
  const matters = Array.from({ length: 300 }, (_, i) => matter(i));
  const situation = Array.from({ length: 60 }, (_, i) => ({
    cites: ["ep_000000000001"],
    markdown: `${i}: ${"On the move. ".repeat(20)}`,
  }));
  const now = personNowOf({
    communicationStyle: [],
    details: [
      { from: "truth", kind: "birthday", text: "--03-12" },
      { from: "truth", kind: "handles", text: "+33600000001" },
      { from: "contacts", kind: "handles", text: "Facebook: ana.t" },
    ],
    episodes: [{ month: "2026-11", titles: ["A walk"] }],
    knows: [],
    matters,
    pictures: [],
    requestsForOwner: [],
    reach: [
      {
        accounts: [
          {
            handle: "+33 6 00 00 00 01",
            open: { lands: "chat", url: "https://wa.me/33600000001" },
          },
        ],
        label: "WhatsApp",
        network: "whatsapp",
      },
    ],
    row: row("person:me"),
    situation,
    today: "2026-03-10",
  });
  expect(now.situation).toEqual(situation);
  expect(JSON.stringify({ ...now, situation: [] }).length).toBeLessThanOrEqual(
    PART_CHARS
  );
  expect(now.open[0]?.id).toBe(matters[0]?.id);
  expect(now.open.length + (now.more?.open ?? 0)).toBe(300);
  expect(now.more?.open).toBeGreaterThan(0);
  // A birthday dated; a handle the reach already opens is not a detail again.
  expect(now.details).toEqual([
    {
      from: "truth",
      kind: "birthday",
      next: { age: null, day: "2026-03-12", left: 2 },
      text: "--03-12",
    },
    { from: "contacts", kind: "handles", text: "Facebook: ana.t" },
  ]);
  now.situation = [];
  const few = personNowOf({ ...now, ...inputsOf(now), matters: [matter(1)] });
  expect(few.more).toBeUndefined();
  // Large asks are cut and counted after his details, which stay whole; pictures stay intact outside list budgeting.
  const details = [
    { from: "truth", kind: "handles", text: "Signal: ana" } as const,
  ];
  const pictures = [
    { id: "pic-1", source: "contacts" },
    { id: "pic-2", source: "whatsapp" },
  ];
  const checks = Array.from({ length: 8 }, () =>
    stubAsk("dec_000000000001", { context: "x".repeat(2000) })
  );
  const crowded = personNowOf({
    ...inputsOf(now),
    details,
    matters: [],
    pictures,
    requestsForOwner: checks,
  });
  expect(crowded.details).toEqual(details);
  expect(crowded.pictures).toEqual(pictures);
  expect(crowded.more?.requestsForOwner).toBeGreaterThan(0);
  expect(crowded.more?.pictures).toBeUndefined();
  const tight = personNowOf(
    {
      ...inputsOf(now),
      details,
      matters: [],
      pictures,
      requestsForOwner: [
        stubAsk("dec_000000000001", { context: "x".repeat(800) }),
      ],
    },
    1100
  );
  expect(tight.details).toEqual(details);
  expect(tight.pictures).toEqual(pictures);
  expect(tight.more?.requestsForOwner).toBe(1);
  // A large list other than the matters (60 long episode titles), with a shared name's wrapper: the whole answer stays within its room, the oldest months cut and counted.
  const episodes = Array.from({ length: 60 }, (_, n) => ({
    month: `2021-${String(12 - (n % 12)).padStart(2, "0")}`,
    titles: [`${"A long afternoon at the market together ".repeat(3)}${n}`],
  }));
  const wrapper = { candidates: [party("person:ana", "Ana")] };
  const room = PART_CHARS - JSON.stringify({ ...wrapper, now: {} }).length;
  const busy = personNowOf(
    { ...now, ...inputsOf(now), episodes, matters: [] },
    room
  );
  expect(JSON.stringify({ ...wrapper, now: busy }).length).toBeLessThanOrEqual(
    PART_CHARS
  );
  expect(busy.episodes[0]).toEqual(episodes[0]);
  expect(busy.episodes.length + (busy.more?.episodes ?? 0)).toBe(60);
  expect(busy.more?.episodes).toBeGreaterThan(0);
  // An organization with 250 domains: cut and counted too.
  const domains = Array.from(
    { length: 250 },
    (_, n) => `shop-number-${n}.example.test`
  );
  const org = personNowOf({
    ...now,
    ...inputsOf(now),
    matters: [],
    organization: { domains, people: [] },
  });
  expect(JSON.stringify(org).length).toBeLessThanOrEqual(PART_CHARS);
  expect((org.domains?.length ?? 0) + (org.more?.domains ?? 0)).toBe(250);
});

/** `now`'s inputs back from a `now` (a second read of the same person). */
const inputsOf = (now: ReturnType<typeof personNowOf>) => ({
  communicationStyle: now.communicationStyle,
  details: [],
  episodes: now.episodes,
  knows: now.knows,
  pictures: [],
  reach: now.reach,
  row: row(now.ref),
  situation: now.situation,
  today: "2026-03-10",
});

test("knows: each part that holds something, with its ref and first sentence; an empty part is left out", () => {
  expect(
    firstSentenceOf([
      "(page built 2026-11-18 03:00 UTC: newer observations are in the evidence, not on it yet)",
      "# Ana\n\n## Now\n- Ana runs the bakery. She opens at six.",
    ])
  ).toBe("Ana runs the bakery.");
  expect(firstSentenceOf(["Evidence:", "Observations:", "(none)"])).toBe(
    undefined
  );
  const read = (part: "page" | "persona") => ({
    ref: { part, subject: "person:ana" },
  });
  expect(
    knowsOf([read("page"), read("persona")], (p) =>
      p === "page" ? ["Who she is, in short. More."] : ["(no persona yet)"]
    )
  ).toEqual([
    { first: "Who she is, in short.", part: "page", ref: "person:ana/page" },
  ]);
});

/** `units` stored and indexed as the watcher indexes them (`reindex`: who each is with as of today). */
const indexed = async (units: Unit[]) => {
  mkdirSync(dirname(INDEX), { recursive: true });
  mkdirSync(UNITS, { recursive: true });
  for (const [day, list] of Map.groupBy(units, (u) => u.date)) {
    writeFileSync(
      join(UNITS, `${day}.jsonl`),
      list.map((u) => `${JSON.stringify(u)}\n`).join("")
    );
  }
  rmSync(INDEX, { force: true });
  await reindex();
};

test("the read with no name: his directory's people and organizations, him left out; a query's matches and its others", async () => {
  await indexed([]);
  writeFileSync(
    INFERRED,
    `${JSON.stringify({
      area: null,
      at: "2026-11-12T03:00:00.000Z",
      confidence: 0.9,
      evidence: [{ quote: "hello there", unit: "unit_1" }],
      id: "inf_test-anna",
      madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
      name: "Test Anna",
      namesAndHandles: ["Test Anna"],
      person: null,
      project: null,
      relation: "a neighbour",
      schemaVersion: 1,
    })}\n`
  );
  const all = PeopleListSchema.parse(await person());
  const refs = all.people.map((r) => r.ref);
  expect(refs).toContain("person:test-ana");
  expect(refs).toContain("person:test-bakery");
  expect(refs).not.toContain("person:me");
  expect(all.people.find((r) => r.ref === "person:test-bakery")).toMatchObject({
    kind: "organization",
    needsYou: false,
  });
  const found = PeopleListSchema.parse(
    await person(undefined, { query: "test ana" })
  );
  expect(found.people.map((r) => r.ref)).toEqual(["person:test-ana"]);
  expect((found.others ?? []).map((p) => p.ref)).toEqual([
    "person:inf_test-anna",
  ]);
  expect(
    PeopleListSchema.parse(
      await person(undefined, { query: "the bakery" })
    ).people.map((r) => r.ref)
  ).toEqual(["person:test-bakery"]);
});

test("`now` of a person and of an organization: their row, reach and open matters; an organization's people and domains", async () => {
  await indexed([]);
  const theirs = matter(1, {
    needsYou: true,
    people: { with: [party("person:test-ana", "Test Ana")] },
  });
  const ana = RecordSchema.parse(
    await person("Test Ana", {}, {}, () =>
      Promise.resolve({ matters: [theirs, matter(2)], requestsForOwner: [] })
    )
  );
  expect(ana).toMatchObject({
    kind: "person",
    name: "Test Ana",
    needsYou: true,
    open: [{ id: theirs.id }],
    ref: "person:test-ana",
    requestsForOwner: [],
  });
  expect(ana.line).toBe("baker, Test Bakery");
  const bakery = RecordSchema.parse(await person("Test Bakery"));
  expect(bakery).toMatchObject({
    domains: ["bakery.example"],
    kind: "organization",
    people: [{ party: { ref: "person:test-ana" }, role: "baker" }],
    reach: [
      {
        accounts: [{ handle: "hello@bakery.example" }],
        network: "mail",
      },
    ],
  });
});

type OpenAsk = Awaited<
  ReturnType<NonNullable<Parameters<typeof person>[3]>>
>["requestsForOwner"][number];

const stubAsk = (ref: string, over: Partial<OpenAsk> = {}): OpenAsk => ({
  about: [],
  asker: "life",
  at: null,
  cardVersion: "0000000000000000",
  clips: [],
  confirm: [],
  context: null,
  deadline: null,
  draft: null,
  goal: null,
  group: "name",
  isWaitingOnOwner: true,
  kind: "person",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: null,
  notSent: null,
  onMatters: [],
  onSilence: null,
  options: [],
  pushId: `push:${ref}`,
  question: ref,
  ref,
  ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
  said: null,
  since: null,
  subject: null,
  title: ref,
  ...over,
});

test("his open checks about someone on no matter: at the top of their `now`, and their row needs him; one on a matter stays with its matter", async () => {
  await indexed([]);
  const guessed = stubAsk("name:ana", {
    likelyPeople: [party("person:test-ana", "Test Ana")],
  });
  const at = stubAsk("at:person:test-bakery~person:test-ana~0000beef");
  const onMatter = stubAsk("person:test-ana", {
    matter: { id: "matter_000000000001", name: "Bread" },
  });
  const open = () =>
    Promise.resolve({ matters: [], requestsForOwner: [guessed, at, onMatter] });
  expect(await person("Test Ana", {}, {}, open)).toMatchObject({
    needsYou: true,
    requestsForOwner: [guessed, at],
  });
  expect(await person("Test Bakery", {}, {}, open)).toMatchObject({
    needsYou: true,
    requestsForOwner: [at],
  });
  const { people } = PeopleListSchema.parse(
    await person(undefined, {}, {}, () =>
      Promise.resolve({ matters: [], requestsForOwner: [onMatter] })
    )
  );
  expect(people.find((r) => r.ref === "person:test-ana")?.needsYou).toBe(false);
  const listed = PeopleListSchema.parse(await person(undefined, {}, {}, open));
  expect(
    listed.people
      .filter((r) => r.needsYou === true)
      .map((r) => r.ref)
      .toSorted()
  ).toEqual(["person:test-ana", "person:test-bakery"]);
});

test("`now` offers the first picture of each source, from the one index read that picks the one in use", async () => {
  await indexed([]);
  const first = { id: "pic-contacts-1", source: "contacts" };
  const whatsapp = { id: "pic-whatsapp", source: "whatsapp" };
  const spy = spyOn(kept, "readPictureIndex").mockReturnValue({
    "person:test-ana": [
      first,
      { id: "pic-contacts-2", source: "contacts" },
      whatsapp,
    ],
  });
  try {
    expect(await person("Test Ana")).toMatchObject({
      picture: { id: "pic-contacts-1" },
      pictures: [first, whatsapp],
    });
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

// Regression case person-now-pictures: readPeople's in-process cache must not freeze pictureIndex across calls.
test("person-now-pictures: a cached readPeople still picks up a fresh picture index read", async () => {
  await indexed([]);
  await person("Test Ana");
  const first = { id: "pic-contacts-1", source: "contacts" };
  const spy = spyOn(kept, "readPictureIndex").mockReturnValue({
    "person:test-ana": [first],
  });
  try {
    expect(await person("Test Ana")).toMatchObject({
      picture: { id: "pic-contacts-1" },
      pictures: [first],
    });
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

test("the edge cases of `now`: a name no one goes by says so with the parties near it", async () => {
  await indexed([]);
  expect(await person("Test Anx")).toEqual({
    near: [expect.objectContaining({ ref: "person:test-ana" })],
    noOne: "Test Anx",
  });
});

test("latest: their newest 1:1 exchanges, five a page by whole days, through one index read a round; before pages back", async () => {
  const chat = "33600000001@s.whatsapp.net";
  const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}`;
  const units = Array.from({ length: 8 }, (_, i) =>
    unitFixture({
      date: day(i + 1),
      end: `${day(i + 1)}T10:05:00.000Z`,
      id: `unit_${String(i + 1).padStart(12, "0")}`,
      key: chat,
      people: ["person:test-ana", "person:me"],
      source: "whatsapp",
      start: `${day(i + 1)}T10:00:00.000Z`,
      title: "Ana B",
    })
  );
  const said = (d: string, fromMe: boolean, text: string): SourceEvent => ({
    at: `${d}T10:0${fromMe ? 1 : 0}:00.000Z`,
    chat,
    chatName: "Ana B",
    fromMe,
    id: `whatsapp:${chat}/${d}${fromMe}`,
    sender: fromMe ? "me" : "Test Ana",
    source: "whatsapp",
    text,
  });
  const real = sources.sourceOf;
  const spy = spyOn(sources, "sourceOf").mockImplementation((name) => ({
    ...real(name),
    read: (since: Date) => {
      const d = since.toISOString().slice(0, 10);
      return [said(d, false, `Hello on ${d}`), said(d, true, "Hi")];
    },
  }));
  try {
    await indexed(units);
    const first = LatestPartSchema.parse(
      await person("Test Ana", { part: "latest" })
    );
    expect(first.latest.map((x) => x.at.slice(0, 10))).toEqual([
      day(8),
      day(7),
      day(6),
      day(5),
      day(4),
    ]);
    expect(first.latest[0]).toEqual({
      at: `${day(8)}T10:00:00.000Z`,
      channel: "whatsapp",
      lines: [
        { by: "them", text: `Hello on ${day(8)}` },
        { by: "him", text: "Hi" },
      ],
      open: { lands: "chat", url: "https://wa.me/33600000001" },
    });
    expect(first.nextBefore).toBe(day(4));
    const second = LatestPartSchema.parse(
      await person("Test Ana", {
        before: first.nextBefore,
        part: "latest",
      })
    );
    expect(second.latest.map((x) => x.at.slice(0, 10))).toEqual([
      day(3),
      day(2),
      day(1),
    ]);
    expect(second.nextBefore).toBeUndefined();
  } finally {
    spy.mockRestore();
  }
});

test("reach-group-as-theirs: a bridged room is theirs by its bridge's portal, never by who wrote or is left in it; a room the bridge no longer has, or a source that is off, gives nothing", async () => {
  const [mine, group, gone] = [
    "!ana:life.local",
    "!team:life.local",
    "!gone:life.local",
  ];
  const line = fakeMessaging([
    { chat: mine, members: ["u0000001"] },
    // Everyone else left the group: one member, as in a 1:1.
    { chat: group, members: ["u0000001"] },
    { chat: gone, members: ["u0000001"] },
  ]);
  const portals = spyOn(
    sources.sourceOf("line"),
    "portalHandleOf"
  ).mockImplementation((room) => (room === mine ? "u0000001" : undefined));
  for (const chat of [mine, group, gone]) {
    line.add(chat, { at: "2026-11-10T10:00:00.000Z", id: `line:${chat}/1` });
  }
  const all = sources.enabledSources();
  const on = (reads: typeof line.reads | undefined) =>
    spyOn(sources, "enabledSources").mockReturnValue(
      all.flatMap((s) => {
        if (s.name !== "line") {
          return [s];
        }
        return reads ? [{ ...s, messaging: reads }] : [];
      })
    );
  await indexed(
    [mine, group, gone].map((key, i) =>
      unitFixture({
        date: `2026-11-1${i}`,
        end: `2026-11-1${i}T10:05:00.000Z`,
        id: `unit_0000000000b${i}`,
        key,
        people: ["person:test-ana", "person:me"],
        source: "line",
        start: `2026-11-1${i}T10:00:00.000Z`,
        title: i === 0 ? "Ana on LINE" : "The team",
      })
    )
  );
  const readLine = () =>
    reachOf({ cards: [], seen: readSeenAccounts("person:test-ana") }).filter(
      (r) => r.network === "line"
    );
  const spy = on(line.reads);
  try {
    expect(readLine()).toEqual([
      {
        accounts: [
          {
            handle: "u0000001",
            lastAt: "2026-11-10T10:05:00.000Z",
            open: {
              lands: "chat",
              url: "life://open?kind=chat&ref=chat%3Aline%7C%21ana%3Alife.local",
            },
            title: "Ana on LINE",
          },
        ],
        label: "LINE",
        network: "line",
      },
    ]);
    on(undefined);
    expect(readLine()).toEqual([]);
  } finally {
    spy.mockRestore();
    portals.mockRestore();
  }
});

test("latest: a mail thread someone else wrote in too is not theirs, though the index files it under them alone", async () => {
  const at = (m: number) => `2026-11-10T10:0${m}:00.000Z`;
  const mail = (m: number, sender: string, text: string): SourceEvent => ({
    at: at(m),
    chat: "thread-quote",
    chatName: "The quote",
    fromMe: sender === "me",
    id: `mail:thread-quote/${m}`,
    sender,
    source: "mail",
    text,
  });
  const events = [
    mail(0, "Test Ana", "Here is the quote"),
    mail(1, "sales@shop.example.test", "Our own quote"),
    mail(2, "me", "Thanks"),
  ];
  const real = sources.sourceOf;
  const spy = spyOn(sources, "sourceOf").mockImplementation((name) => ({
    ...real(name),
    read: () => events,
  }));
  try {
    await indexed([
      unitFixture({
        date: "2026-11-10",
        end: at(2),
        id: "unit_0000000000a1",
        key: "thread-quote",
        people: [
          "person:me",
          "unknown:Test Ana",
          "unknown:sales@shop.example.test",
        ],
        source: "mail",
        start: at(0),
        title: "The quote",
      }),
    ]);
    // The index leaves out the sender no one knows: the thread reads as hers alone.
    expect(
      readPersonUnits(["person:test-ana"], { count: 5, kinds: ["mail"] }).map(
        (u) => u.people.toSorted()
      )
    ).toEqual([["person:me", "person:test-ana"]]);
    const read = LatestPartSchema.parse(
      await person("Test Ana", { part: "latest" })
    );
    expect(read.latest).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

test("the edge cases of `now`: a name two go by gives them as candidates, and the first's `now`", async () => {
  await indexed([]);
  const file = join(OWNER_DATA_DIR, "truth", "people.yaml");
  const was = readFileSync(file, "utf8");
  writeFileSync(
    file,
    `${was}  - id: test-ana-two\n    name: Ana Two\n    aliases: [Test Ana]\n`
  );
  try {
    const read = CandidatesSchema.parse(await person("Test Ana"));
    expect(read.candidates.map((p) => p.ref)).toEqual([
      "person:test-ana",
      "person:test-ana-two",
    ]);
    expect(read.now?.ref).toBe("person:test-ana");
  } finally {
    writeFileSync(file, was);
  }
});

test("a name a hundred go by: the candidates take a quarter of the room at most, the rest counted; the whole answer keeps within it", async () => {
  await indexed([]);
  const file = join(OWNER_DATA_DIR, "truth", "people.yaml");
  const was = readFileSync(file, "utf8");
  const many = Array.from(
    { length: 100 },
    (_, n) =>
      `  - id: test-ana-${n}\n    name: Ana Number ${n}\n    aliases: [Test Ana]\n`
  ).join("");
  writeFileSync(file, `${was}${many}`);
  try {
    const read = CandidatesSchema.parse(await person("Test Ana"));
    expect(JSON.stringify(read).length).toBeLessThanOrEqual(PART_CHARS);
    expect(JSON.stringify(read.candidates).length).toBeLessThanOrEqual(
      PART_CHARS / 4
    );
    expect(read.candidates.length + (read.more?.candidates ?? 0)).toBe(101);
  } finally {
    writeFileSync(file, was);
  }
});

test("now reads only the episode files the index names for them: an earlier line's day and its latest, never another day's", async () => {
  const line = (day: string, id: string, title: string, people: string[]) =>
    `${JSON.stringify({ copies: [], day, end: null, id, importance: 2, madeBy, people: people.map((ref) => ({ ref, role: "with" })), place: null, schemaVersion: 1, start: `${day} 12:00`, title, units: ["unit_000000000001"], what: "They talk.", within: null })}\n`;
  const file = (day: string) => join(EPISODES, `${day}.jsonl`);
  mkdirSync(EPISODES, { recursive: true });
  try {
    writeFileSync(
      file("2026-10-01"),
      line("2026-10-01", "ep_00000000000a", "Lunch", ["person:test-ana"]) +
        // A tea the same day she was in until its latest line left her out: her lunch's day file holds its old line.
        line("2026-10-01", "ep_00000000000d", "Tea", ["person:test-ana"])
    );
    // The lunch read again a day later, now a walk too: its latest line.
    writeFileSync(
      file("2026-10-03"),
      line("2026-10-01", "ep_00000000000a", "Lunch, then a walk", [
        "person:test-ana",
      ]) +
        // A coffee she was in until its latest line, read a day later, left her out.
        line("2026-10-03", "ep_00000000000c", "Coffee", []) +
        line("2026-10-01", "ep_00000000000d", "Tea", [])
    );
    writeFileSync(
      file("2026-10-02"),
      line("2026-10-02", "ep_00000000000b", "Errands", []) +
        line("2026-10-02", "ep_00000000000c", "Coffee", ["person:test-ana"])
    );
    await reindex();
    // A day of no episode of hers, unreadable: reading it would throw.
    writeFileSync(file("2026-10-02"), "not an episode\n");
    const now = EpisodesNowSchema.parse(await person("Test Ana"));
    expect(now.episodes.flatMap((m) => m.titles)).toEqual([
      "Lunch, then a walk",
    ]);
    // An index from before `episode_days`: the read says it is being rebuilt, never reads every day (2 Oct would throw).
    const db = new Database(INDEX);
    db.run("drop table episode_days");
    db.close();
    await expect(person("Test Ana")).rejects.toThrow("rebuilding its index");
  } finally {
    rmSync(EPISODES, { force: true, recursive: true });
  }
});

test("reach keeps to its room with long Contacts labels; every account it has no room for is in details; an organization's four addresses all show", () => {
  const phones = Array.from(
    { length: 40 },
    (_, n) => `+336000001${String(n).padStart(2, "0")}`
  );
  const label = "A very long Contacts label for this number ".repeat(4);
  const reach = reachOf({
    cards: [
      {
        addresses: [],
        birthday: null,
        company: null,
        handles: phones,
        id: "card-many",
        labels: Object.fromEntries(phones.map((p) => [p, label])),
        name: "Test Ana",
        profiles: [],
        related: [],
        work: null,
      },
    ],
    seen: [],
  });
  const now = personNowOf({
    communicationStyle: [],
    details: [],
    episodes: [],
    requestsForOwner: [],
    knows: [],
    matters: [],
    pictures: [],
    reach,
    row: row("person:test-ana"),
    situation: [],
    today: "2026-03-10",
  });
  expect(JSON.stringify(now).length).toBeLessThanOrEqual(PART_CHARS);
  const inReach = new Set(
    now.reach.flatMap((r) => r.accounts.map((a) => a.handle))
  );
  const inDetails = now.details.map((d) => d.text).join("\n");
  for (const phone of phones) {
    expect(inReach.has(phone) || inDetails.includes(phone)).toBe(true);
  }
  expect(inReach.size).toBeLessThan(phones.length);
  const mails = ["a", "b", "c", "d"].map((x) => `${x}@bakery.example.test`);
  const org = reachOf({
    cards: [],
    party: { handles: { email: mails, phone: [], whatsapp: [] } },
    seen: [],
  });
  expect(
    personNowOf({
      ...now,
      ...inputsOf(now),
      matters: [],
      reach: org,
    }).reach.flatMap((r) => r.accounts.map((a) => a.handle))
  ).toEqual(mails);
});

test("an organization's 120 addresses: following `moreReach` and each `next` through fetch gives every one, in order, each page within its room", async () => {
  const mails = Array.from(
    { length: 120 },
    (_, n) => `team${n}@bakery.example.test`
  );
  const subject = `test-${"b".repeat(400)}`;
  const reach = reachOf({
    cards: [],
    party: { handles: { email: mails, phone: [], whatsapp: [] } },
    seen: [],
  });
  // A Contacts label as long as the whole part: its end goes, the handle and link stay.
  const firstReach = reach[0];
  if (!firstReach?.accounts[0]) {
    throw new Error("missing reach account");
  }
  firstReach.accounts[0].title = "Label 😀 ".repeat(800);
  const now = personNowOf({
    communicationStyle: [],
    details: [],
    episodes: [],
    requestsForOwner: [],
    knows: [],
    matters: [],
    pictures: [],
    reach,
    row: row(`person:${subject}`),
    situation: [],
    today: "2026-03-10",
  });
  const readPerson = (name: string, o: { part: string; span?: string }) => {
    // Every ref handed out names this subject's reach part.
    expect([name, o.part]).toEqual([subject, "reach"]);
    return Promise.resolve(
      reachPageOf(reach, Number(o.span ?? 0), `person:${name}`)
    );
  };
  const heard: string[] = [];
  let ref: string | undefined = now.moreReach;
  let pages = 0;
  while (typeof ref === "string" && ref !== "") {
    const page = ReachPageSchema.parse(
      await openById(ref, undefined, undefined, readPerson)
    );
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(PART_CHARS);
    heard.push(...page.reach.flatMap((r) => r.accounts.map((a) => a.handle)));
    ref = page.next;
    pages += 1;
  }
  expect(pages).toBeGreaterThan(1);
  expect(heard).toEqual(mails);
});

test("his own situation is checked against the episodes the index holds, by the ids it cites: no episode file is read", async () => {
  const line = `${JSON.stringify({ copies: [], day: "2026-10-04", end: null, id: "ep_00000000000e", importance: 2, madeBy, people: [], place: null, schemaVersion: 1, start: "2026-10-04 12:00", title: "Moving day", units: ["unit_000000000001"], what: "He moves.", within: null })}\n`;
  const file = join(EPISODES, "2026-10-04.jsonl");
  mkdirSync(EPISODES, { recursive: true });
  writeJson(situationPath(OWNER), {
    built: "2026-11-05T00:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: { ...madeBy, prompt: promptNameOf("memory-owner-situation.v2") },
    parts: [
      { cites: ["ep_00000000000e"], markdown: "You moved flats." },
      { cites: ["ep_00000000000f"], markdown: "An episode since gone." },
    ],
    schemaVersion: 2,
    shown: [],
    subject: OWNER,
  });
  try {
    writeFileSync(file, line);
    await reindex();
    // Unreadable now: reading any episode file would throw.
    writeFileSync(file, "not an episode\n");
    const now = JSON.stringify(await person("Test Owner"));
    expect(now).toContain("You moved flats.");
    expect(now).not.toContain("since gone");
  } finally {
    rmSync(EPISODES, { force: true, recursive: true });
    rmSync(situationPath(OWNER), { force: true });
  }
});

import { expect, spyOn, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { daysBefore } from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import type { Closeness } from "../../records/closeness-line";
import { Correction } from "../../records/correction";
import type { SourceEvent } from "../../records/source";
import { chatDays } from "../../test-data/closeness-oracle";
import { periodWorld } from "../../test-data/period-world";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, WATCH } from "../../voice-server/voice-store";
import { organizationTestOf } from "../refs/ref-kinds";
import { pagePath } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { LIFE_MAIL } from "../units/life-mail";
import {
  bucket,
  closenessTally,
  contextPeopleBy,
  directChats,
  directOf,
  dueFor,
  levelsNow,
  pagedBy,
  pagedNow,
  parseLevels,
  personallyClose,
  readWithPeople,
  voiceDays,
  YEARS,
} from "./closeness";
import { closeness, readClosenessDays } from "./closeness-writer";
import { foldsOf } from "./who";

const msg = (
  chat: string,
  at: string,
  fromMe: boolean,
  sender = chat
): SourceEvent => ({
  at,
  chat,
  fromMe,
  id: `${chat}:${at}`,
  sender: fromMe ? "me" : sender,
  source: "whatsapp",
  text: "…",
});

test("closeness counts 1:1 chats and mail only, by the day each side wrote; a group or a mailing list says nothing", () => {
  const resolve = (s: string) =>
    ({
      "+1": "person:ann",
      "+2": "person:bob",
      "ann@x.com": "person:ann",
      lid1: "person:bob",
    })[s] ?? null;
  const days = chatDays(
    [
      msg("+1", "2026-10-01T10:00:00.000Z", false),
      msg("+1", "2026-10-01T11:00:00.000Z", true),
      msg("+1", "2026-10-02T10:00:00.000Z", false),
      msg("grp", "2026-10-01T10:00:00.000Z", false, "+1"),
      msg("grp", "2026-10-01T10:05:00.000Z", false, "+2"),
      msg("+9", "2026-10-01T10:00:00.000Z", false),
      // A chat only he wrote in counts for its person, one way.
      msg("+2", "2026-10-02T09:00:00.000Z", true),
      // One person writing from two handles in one chat is still a 1:1.
      msg("bob-chat", "2026-10-02T10:00:00.000Z", false, "+2"),
      msg("bob-chat", "2026-10-02T10:01:00.000Z", false, "lid1"),
      // A mail thread both ways: a mail day, not a chat day.
      {
        ...msg("thread", "2026-10-02T11:00:00.000Z", false, "ann@x.com"),
        source: "mail" as const,
      },
      {
        ...msg("thread", "2026-10-02T12:00:00.000Z", true),
        source: "mail" as const,
      },
      // A group by its id, though only one other person wrote in it, and a newsletter.
      msg("120@g.us", "2026-10-01T10:00:00.000Z", false, "+2"),
      { ...msg("+2", "2026-10-01T10:00:00.000Z", false), bulk: true },
    ],
    resolve
  );
  expect([...days.keys()].sort()).toEqual(["person:ann", "person:bob"]);
  const t = closenessTally(
    days.get("person:ann") ?? new Map<string, ClosenessDay>(),
    "2026-10-02"
  );
  expect(t).toMatchObject({
    first: "2026-10-01",
    last: "2026-10-02",
    mail: 1,
    twoWay: 1,
    voice: 0,
  });
  expect(
    closenessTally(
      days.get("person:bob") ?? new Map<string, ClosenessDay>(),
      "2026-10-02"
    ).recent
  ).toBeGreaterThan(0.3);
  // A day both ways weighs 1, one way 0.3, the more of chat and mail (day 2: one way in chat, both ways in mail).
  expect(t.recent).toBe(2);
  expect(bucket(t)).toBe("2/2");

  // A disputed WhatsApp call (positive message seconds, zero native seconds) does not count as a voice day.
  const disputed = chatDays(
    [
      {
        ...msg("+1", "2026-10-03T10:00:00.000Z", false),
        phoneCall: {
          history: { at: "2026-10-03T10:00:00.000Z", seconds: 0 },
          seconds: 30,
          video: false,
        },
        text: "",
      },
    ],
    resolve
  );
  expect(disputed.get("person:ann")).toBeUndefined();
});

type ClosenessDay =
  Parameters<typeof closenessTally>[0] extends Map<string, infer V> ? V : never;

const row = (person: string, over: Partial<Closeness> = {}): Closeness => ({
  at: "2026-10-20T00:00:00.000Z",
  counts: "0/0",
  madeBy: {
    engine: "claude",
    model: "m",
    prompt: "memory-closeness.v1",
    run: "r",
  },
  person,
  personal: "acquaintance",
  schemaVersion: 1,
  service: false,
  why: "…",
  work: "acquaintance",
  ...over,
});

test("a level keeps a page when close or once close, never a service's or an organization's; his word wins; a folded person is the kept one", () => {
  const rows = new Map([
    ["person:ann", row("person:ann", { personal: "inner" })],
    ["person:bob", row("person:bob", { work: "regular" })],
    ["person:old", row("person:old", { personal: "faded" })],
    ["person:bank", row("person:bank", { personal: "regular", service: true })],
    ["person:joe", row("person:joe", { personal: "inner" })],
    ["person:test-bakery", row("person:test-bakery", { work: "regular" })],
    // Folded into Ann: only Ann's own judgment counts.
    ["person:ann2", row("person:ann2", { at: "2026-10-21T00:00:00.000Z" })],
  ]);
  const corrections: Correction[] = [
    Correction.parse({
      at: "2026-10-20T00:00:00.000Z",
      kind: "closeness",
      person: "person:joe",
      personal: "acquaintance",
      schemaVersion: 1,
    }),
    Correction.parse({
      at: "2026-10-20T00:00:00.000Z",
      from: "person:ann2",
      kind: "same-person",
      schemaVersion: 1,
      to: "person:ann",
    }),
  ];
  const { canon } = foldsOf([], [], corrections, []);
  const levels = levelsNow(rows, {
    canon,
    corrections,
    // A service in closeness's own judgment, or one of his directory's organizations, is an organization.
    isOrganization: organizationTestOf(
      [{ id: "test-bakery" }],
      new Map(),
      { canon, corrections },
      () => rows
    ),
  });
  expect(levels.get("person:joe")).toMatchObject({
    personal: "acquaintance",
    why: "your word",
  });
  expect(levels.has("person:ann2")).toBe(false);
  expect(levels.get("person:ann")?.personal).toBe("inner");
  // Someone waiting keeps a page until judged; a judgment beats waiting (joe).
  expect([...pagedBy(levels, ["person:new", "person:joe"])].sort()).toEqual([
    "person:ann",
    "person:bob",
    "person:me",
    "person:new",
    "person:old",
  ]);
  // Close personally, now or once: Between us. Not work, not a service, not one he lowered.
  expect([...personallyClose(levels)].sort()).toEqual([
    "person:ann",
    "person:old",
  ]);
  // Shown to every memory call: the owner, and those close now, personally or at work. Not once close, not a service, not one he lowered.
  expect([...contextPeopleBy(levels)].sort()).toEqual([
    "person:ann",
    "person:bob",
    "person:me",
  ]);
});

test("the judgment is checked: a person not asked about, twice, or a level out of the list is refused", () => {
  const asked = new Map([["person:ann", "1/2"]]);
  const { invalid, rows } = parseLevels(
    {
      people: [
        {
          person: "person:ann",
          personal: "inner",
          why: "partner",
          work: "acquaintance",
        },
        {
          person: "person:ann",
          personal: "regular",
          why: "again",
          work: "acquaintance",
        },
        { person: "person:zed", personal: "inner", why: "?", work: "inner" },
        { person: "person:ann", personal: "best", why: "?", work: "inner" },
      ],
    },
    asked,
    {
      at: "2026-10-20T00:00:00.000Z",
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: "memory-closeness.v1",
        run: "r",
      },
    }
  );
  expect(invalid).toBe(3);
  expect(rows.map((r) => [r.person, r.personal, r.counts])).toEqual([
    ["person:ann", "inner", "1/2"],
  ]);
});

test("voice days are the days someone spoke in a live recording since the window's start, by lifelog's own speakers", () => {
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [
        turnFixture(0, "2026-10-14T10:01:00.000Z", "p1", "Anne-Sophie"),
        turnFixture(1, "2026-10-14T10:02:00.000Z", null, null),
        turnFixture(2, "2023-10-14T10:03:00.000Z", "p1", "Anne-Sophie"),
      ],
    })
  );
  const days = voiceDays(
    store,
    (s) => (s === "p1" ? "person:anne" : null),
    new Date("2024-01-01T00:00:00Z")
  );
  expect([...days.keys()]).toEqual(["person:anne"]);
  expect([...(days.get("person:anne")?.values() ?? [])]).toEqual([
    { chat: { got: 0, sent: 0 }, mail: { got: 0, sent: 0 }, voice: true },
  ]);
});

test("judged again only when the rounded counts moved or the prompt changed; everyone in his directory, the rest from some lasting", () => {
  const t = (lasting: number) => ({
    ...closenessTally(new Map(), "2026-10-20"),
    lasting,
  });
  const judged = new Map([
    [
      "person:ann",
      row("person:ann", {
        counts: bucket(t(3)),
        madeBy: {
          engine: "claude",
          model: "m",
          prompt: "memory-closeness.v1",
          run: "r",
        },
      }),
    ],
    [
      "person:bob",
      row("person:bob", {
        counts: bucket(t(3)),
        madeBy: {
          engine: "claude",
          model: "m",
          prompt: "closeness.v0",
          run: "r",
        },
      }),
    ],
  ]);
  const due = dueFor(
    [
      { ref: "person:ann", t: t(3) },
      { ref: "person:bob", t: t(3) },
      { ref: "person:cid", t: t(0.2) },
      { ref: "person:dad", t: t(0) },
      { ref: "person:eli", t: t(2) },
      { ref: "person:me", t: t(9) },
    ],
    judged,
    new Set(["person:dad"])
  ).map((d) => d.ref);
  expect(due).toEqual(["person:bob", "person:dad", "person:eli"]);
  // A written page waits: judged with nothing counted.
  expect(
    dueFor(
      [{ ref: "person:inf_x", t: t(0) }],
      new Map(),
      new Set(["person:inf_x"])
    )
  ).toHaveLength(1);
  // Nothing counted: no first or last day, not today.
  expect(closenessTally(new Map(), "2026-10-20")).toMatchObject({
    first: null,
    last: null,
  });
});

test("a WhatsApp or iMessage chat that isn't a group by its id is 1:1, a handle Life can't place included; on a bridged network two senders are a group", () => {
  const resolve = (s: string) => (s === "+3" ? "person:cat" : null);
  const at = "2026-10-01T10:00:00.000Z";
  const days = chatDays(
    [
      msg("+3", at, false, "+3"),
      msg("+3", at, false, "lid-unplaced"),
      { ...msg("!room", at, false, "+3"), source: "line" as const },
      { ...msg("!room", at, false, "someone"), source: "line" as const },
    ],
    resolve
  );
  expect([...days.keys()]).toEqual(["person:cat"]);
  expect([...(days.get("person:cat")?.values() ?? [])][0]?.chat.got).toBe(2);
});

test("a closeness correction names a personal or a work level", () => {
  const base = {
    at: "2026-10-20T00:00:00.000Z",
    kind: "closeness",
    person: "person:ann",
    schemaVersion: 1,
  };
  expect(Correction.safeParse({ ...base, personal: "inner" }).success).toBe(
    true
  );
  expect(Correction.safeParse(base).success).toBe(false);
});

test("a written page stays until its person is judged: no closeness ledger deletes no page", async () => {
  const path = pagePath("person:inf_new");
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, "# New\n");
  try {
    expect(
      await pagedNow({
        canon: (r) => r,
        corrections: [],
        isOrganization: () => false,
        truth: { people: [] },
      })
    ).toContain("person:inf_new");
  } finally {
    await rm(path);
  }
});

test("a person's 1:1 chats on two apps are theirs together; a group, a mailing list and a chat with no one else are no one's", () => {
  const resolve = (s: string) =>
    ({ "+1": "person:ann", "ann@x.com": "person:ann" })[s] ?? null;
  const mail: SourceEvent = {
    ...msg("t1", "2026-10-02T10:00:00.000Z", false, "ann@x.com"),
    source: "mail",
  };
  const chats = directChats(
    [
      msg("+1", "2026-10-01T10:00:00.000Z", false),
      msg("+1", "2026-10-01T11:00:00.000Z", true),
      mail,
      {
        ...msg("list", "2026-10-01T10:00:00.000Z", false, "ann@x.com"),
        bulk: true,
        source: "mail",
      },
      msg("120@g.us", "2026-10-01T10:00:00.000Z", false, "+1"),
      msg("120@g.us", "2026-10-01T10:05:00.000Z", false, "+2"),
      msg("+9", "2026-10-01T10:00:00.000Z", true),
    ],
    resolve
  );
  expect([...chats.keys()]).toEqual(["person:ann"]);
  expect(chats.get("person:ann")?.map((e) => e.id)).toEqual([
    "+1:2026-10-01T10:00:00.000Z",
    "+1:2026-10-01T11:00:00.000Z",
    "t1:2026-10-02T10:00:00.000Z",
  ]);
});

test.each([
  ["completed", 60],
  ["missed", 0],
  ["unseen", undefined],
] as const)(
  "a %s WhatsApp phoneCall counts only a completed voice day, never a message",
  (_, seconds) => {
    const days = chatDays(
      [
        {
          ...msg("+1", "2026-10-01T10:00:00.000Z", false),
          phoneCall: { history: null, seconds, video: false },
          text: "",
        },
      ],
      (s) => (s === "+1" ? "person:ann" : null)
    );
    expect([...days.values()].flatMap((d) => [...d.values()])).toEqual(
      typeof seconds === "number" && seconds !== 0
        ? [
            {
              chat: { got: 0, sent: 0 },
              mail: { got: 0, sent: 0 },
              voice: true,
            },
          ]
        : []
    );
  }
);

test("completed 1:1 calls of every source are voice days, never messages or extra recording days", () => {
  const at = "2026-10-01T10:00:00.000Z";
  const call = {
    ...msg("+1", at, false),
    phoneCall: { seconds: 60, video: false },
  };
  const days = chatDays(
    [
      call,
      { ...call, source: "phone" },
      { ...call, source: "line" },
      {
        ...call,
        at: "2026-10-02T10:00:00.000Z",
        phoneCall: { seconds: 0, video: false },
      },
      { ...call, at: "2026-10-03T10:00:00.000Z", phoneCall: { video: true } },
      { ...call, at: "2026-10-04T10:00:00.000Z", chat: "120@g.us" },
    ],
    (s) => (s === "+1" ? "person:ann" : null)
  );
  const of = days.get("person:ann");
  expect(of?.size).toBe(1);
  expect(of?.values().next().value).toEqual({
    chat: { got: 0, sent: 0 },
    mail: { got: 0, sent: 0 },
    voice: true,
  });
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [turnFixture(0, at, "s1", "Ann")],
    })
  );
  voiceDays(
    store,
    (s) => (s === "s1" ? "person:ann" : null),
    new Date(at),
    days
  );
  expect(
    closenessTally(of ?? new Map<string, ClosenessDay>(), "2026-10-01")
  ).toMatchObject({
    recent: 2,
    twoWay: 0,
    voice: 1,
  });
  store.close();
});

test("the read with people leaves out bulk mail and Life's own mail, for every step that reads it", async () => {
  const sources = await import("../units/sources");
  const mail = (id: string, extra: Partial<SourceEvent> = {}): SourceEvent => ({
    at: "2026-10-01T12:00:00.000Z",
    chat: id,
    fromMe: false,
    id,
    sender: "ana@example.com",
    source: "mail",
    text: "x",
    ...extra,
  });
  const read = () => [
    mail("from-a-person"),
    mail("a-newsletter", { bulk: true }),
    mail("lifes-report", {
      chatName: `${LIFE_MAIL.subject}10 Nov`,
      sender: LIFE_MAIL.from ?? "",
    }),
  ];
  const tables = spyOn(sources, "tables").mockReturnValue({
    ...sources.tablesOf([]),
    WITH_PEOPLE: { mail: read },
  });
  try {
    const { events, failed } = await readWithPeople();
    expect(events.map((e) => e.id)).toEqual(["from-a-person"]);
    expect(failed).toEqual([]);
  } finally {
    tables.mockRestore();
  }
});

test("the people named get their one-to-one messages, in the order given; a name that is no one's gets none", async () => {
  const { readPeople } = await import("./read-people");
  const mine = (id: string, chatName: string): SourceEvent => ({
    at: "2026-10-01T12:00:00.000Z",
    chat: id,
    chatName,
    fromMe: false,
    id,
    sender: id,
    source: "whatsapp",
    text: "x",
  });
  const events = [mine("a", "Test Ana"), mine("b", "Someone Else")];
  const named = directOf(
    ["nobody at all", "Test Ana"],
    events,
    await readPeople()
  );
  expect(named.map((n) => [n.known, n.messages.map((m) => m.id)])).toEqual([
    [undefined, []],
    ["test-ana", ["a"]],
  ]);
});

test("voice-refold-closeness-skips-judging: a ready refolding voice source leaves levels untouched", async () => {
  const before = readSettings().sources;
  const path = pagePath("person:inf_refold");
  const server = voiceServer({});
  const models = await import("../../models/llm");
  const asked = spyOn(models, "askOnce").mockResolvedValue({});
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, "# Refold test\n");
  const store = openStore();
  voiceDbOf(store).run("update feed_state set refolding = 1");
  store.close();
  const input = periodWorld().deps;
  try {
    setSettings({ sources: ["voice"] });
    const result = await closeness(input);
    expect(result.due).toBeGreaterThan(0);
    expect(result.unread).toEqual(["voice"]);
    expect(result.judged).toBe(0);
    expect(asked).not.toHaveBeenCalled();
    setSettings({ sources: [] });
    const off = await closeness(input);
    expect(off.unread).toEqual([]);
    expect(asked).toHaveBeenCalled();
  } finally {
    asked.mockRestore();
    setSettings({ sources: before });
    server.close();
    await rm(path);
    await rm(WATCH, { force: true, recursive: true });
  }
});

test("closeness-due-same-as-raw-events: each night's tallies and due set through the cursor equal those counted from every raw event", () => {
  const world = periodWorld();
  const resolve = (s: string) =>
    ({ "+1": "person:ann", "+2": "person:bob", "+3": "person:cid" })[s] ?? null;
  const at = (day: string, h = 10) =>
    `${day}T${String(h).padStart(2, "0")}:00:00.000Z`;
  const all: SourceEvent[] = [];
  // Ann writes every week both ways; Bob goes quiet after two months (his bucket moves by decay alone); Cid's only
  // days are over three years old by the end (the window passes them).
  for (let d = 0; d < 400; d += 7) {
    const day = daysBefore("2027-01-01", 400 - d);
    all.push(msg("+1", at(day), true), msg("+1", at(day, 11), false));
    if (d < 60) {
      all.push(msg("+2", at(day), false, "+2"), msg("+2", at(day, 12), true));
    }
  }
  all.push(
    msg("+3", at(daysBefore("2027-01-01", YEARS * 365 + 100)), false, "+3"),
    msg("+3", at(daysBefore("2027-01-01", YEARS * 365 + 100), 11), true)
  );
  const judged = new Map<string, Closeness>();
  let quietDue = 0;
  const prompt = "memory-closeness.v1";
  for (let n = 0; n <= 400; n += 10) {
    const today = daysBefore("2027-01-01", 400 - n);
    const now = `${today}T23:00:00.000Z`;
    const from = daysBefore(today, YEARS * 365);
    // An old month edited on one night: a message of Ann's from long ago goes.
    const seen = all.filter((e) => e.at <= now && !(n >= 200 && e === all[1]));
    world.set(seen);
    const raw = chatDays(
      seen.filter((e) => localDate(e.at) >= from),
      resolve
    );
    const cursor = readClosenessDays(resolve, today, world.deps);
    const talliesOf = (days: typeof raw) =>
      [...days].map(([ref, of]) => ({ ref, t: closenessTally(of, today) }));
    expect(
      talliesOf(cursor.days).toSorted((a, b) => a.ref.localeCompare(b.ref))
    ).toEqual(talliesOf(raw).toSorted((a, b) => a.ref.localeCompare(b.ref)));
    // A prompt bump on one night; a newly waiting person with nothing counted from another.
    const waiting = new Set(n >= 300 ? ["person:dan"] : []);
    if (n === 250) {
      for (const [ref, c] of judged) {
        judged.set(ref, {
          ...c,
          madeBy: { ...c.madeBy, prompt: "memory-closeness.v0" },
        });
      }
    }
    for (const ref of waiting) {
      raw.set(ref, raw.get(ref) ?? new Map<string, ClosenessDay>());
      cursor.days.set(
        ref,
        cursor.days.get(ref) ?? new Map<string, ClosenessDay>()
      );
    }
    const due = dueFor(talliesOf(cursor.days), judged, waiting);
    expect(due.map((d) => d.ref).sort()).toEqual(
      dueFor(talliesOf(raw), judged, waiting)
        .map((d) => d.ref)
        .sort()
    );
    quietDue += Number(
      n > 100 && n !== 250 && due.some((d) => d.ref === "person:bob")
    );
    cursor.commit();
    // A capped backlog: every other night only the first due person is judged, the rest wait for the next.
    for (const d of n % 20 === 0 ? due.slice(0, 1) : due) {
      judged.set(
        d.ref,
        row(d.ref, {
          counts: bucket(d.t),
          madeBy: { engine: "claude", model: "m", prompt, run: "r" },
        })
      );
    }
  }
  // The quiet one moved by decay alone, and Cid left the window.
  expect(quietDue).toBeGreaterThan(0);
  expect(
    readClosenessDays(resolve, "2027-01-01", world.deps).days.has("person:cid")
  ).toBe(false);
});

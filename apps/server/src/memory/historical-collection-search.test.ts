import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeWhole } from "../core/files";
import { OWNER_DATA_DIR } from "../core/paths";
import type { SourceEvent } from "../records/source";
import { buildIndex } from "../test-data/build-index";
import { unit as unitFixture } from "../test-data/record-fixtures";
import { writePassages } from "../test-data/write-passages";
import { readChatsPage } from "./lookups/words";
import { readPeople } from "./people/read-people";
import { readChatsTitled } from "./people/titled-chats";
import { chatHits, mailHits } from "./search/chat-hits";
import { reindex } from "./search/index-writer";
import { INDEX, UNITS, ZONES } from "./store/memory-paths";
import { noteZones } from "./time/note-zones";
import { localDate } from "./time/zone-store";
import { messageUnits } from "./units/build-units";
import { lifeChat } from "./units/units";

// Midday in the test zone (Lagos), and still: a message minutes before "now" is on today's date whatever the real hour
// (they failed in the minutes after its midnight).
beforeEach(() => setSystemTime(new Date("2026-12-07T12:00:00.000Z")));
afterEach(() => setSystemTime());

const event = (
  id: string,
  at: string,
  source: SourceEvent["source"] = "line"
): SourceEvent => ({
  at,
  chat: source === "claude" ? "claude:old-room" : "old-room",
  chatName: "Old room",
  fromMe: true,
  id,
  sender: "owner",
  source,
  text: "The ancient cobalt plan",
});

test("stored ancient chats and pruned assistant writing remain searchable without any source scan", async () => {
  const all = [
    event("a", "2001-02-01T12:00:00.000Z"),
    event("b", "2001-02-02T12:00:00.000Z", "claude"),
  ];
  writePassages(all, { from: "2001-02-01", to: "2001-02-02" }, [], {
    claude: () => [],
    line: () => [],
  });
  const hits = (await chatHits("ancient cobalt")).join("\n");
  expect(hits).toContain("(line, chat old-room)");
  expect(hits).toContain("(claude, fetch claude:old-room)");
  expect(
    (await chatHits("cobalt", { from: "2002-01-01" })).join("\n")
  ).not.toContain("ancient cobalt");
});

test("stored ancient mail retains its owning thread-day fetch id", async () => {
  writePassages(
    [
      {
        ...event("mail:a", "2001-03-01T12:00:00.000Z", "mail"),
        text: "Old room\nThe ancient cobalt plan",
      },
    ],
    { from: "2001-03-01", to: "2001-03-01" },
    [],
    { mail: () => [] }
  );
  const hits = await mailHits("ancient cobalt");
  expect(hits).toHaveLength(1);
  expect(hits[0]).toStartWith("- unit_");
  expect(hits[0]).toContain("ancient cobalt");
});

/** A unit of `events`' chat-day, filed with `people` as the index lists them. */
const chatDay = (n: number, events: SourceEvent[], people: string[]) => {
  const first = events[0];
  const last = events.at(-1);
  if (first === undefined || last === undefined) {
    throw new Error("chatDay requires at least one event");
  }
  return unitFixture({
    date: first.at.slice(0, 10),
    end: last.at,
    id: `unit_${String(n).padStart(12, "0")}`,
    key: first.chat,
    people,
    source: "line",
    start: first.at,
  });
};

test("who: their one-to-one chats whole and their own words in groups, deleted ones included, through their units; before pages back", async () => {
  const say = (
    id: string,
    at: string,
    chat: string,
    sender: string,
    text: string,
    over: Partial<SourceEvent> = {}
  ): SourceEvent => ({
    at: `2001-02-${at}:00.000Z`,
    chat,
    chatName: chat,
    fromMe: sender === "me",
    id,
    sender,
    source: "line",
    text,
    ...over,
  });
  const direct = [
    say("a1", "01T10:00", "ana-room", "Test Ana", "Hello there"),
    say("a2", "01T10:05", "ana-room", "me", "Hi Ana"),
    say("a3", "01T10:06", "ana-room", "Test Ana", "Taken back", {
      deleted: true,
    }),
  ];
  const group = [
    say("g1", "02T09:00", "climbing", "Test Ana", "I am in"),
    say("g2", "02T09:01", "climbing", "Zed Moss", "Me too"),
    say("g3", "02T09:02", "climbing", "me", "Great"),
  ];
  const other = [say("z1", "03T09:00", "zed-room", "Zed Moss", "Zed alone")];
  // A handle no one is known by: its own units, filed as written.
  const stranger = [
    say("s1", "04T09:00", "+66600000009", "+66600000009", "Who is this"),
  ];
  const units = [
    chatDay(1, direct, ["person:test-ana", "person:me"]),
    chatDay(2, group, ["person:test-ana", "unknown:Zed Moss", "person:me"]),
    chatDay(3, other, ["unknown:Zed Moss"]),
    chatDay(4, stranger, ["unknown:+66600000009"]),
  ];
  const all = [...direct, ...group, ...other, ...stranger];
  const reads: string[] = [];
  const line = (from: Date, to?: Date) => {
    reads.push(from.toISOString());
    return all.filter(
      (e) => e.at >= from.toISOString() && (!to || e.at < to.toISOString())
    );
  };
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(dirname(INDEX), { recursive: true });
  try {
    for (const u of units) {
      writeFileSync(join(UNITS, `${u.date}.jsonl`), `${JSON.stringify(u)}\n`);
    }
    buildIndex(
      [],
      INDEX,
      {
        corrections: [],
        live: new Set(),
        retired: new Map(),
        standing: new Map(),
      },
      units.map((unit) => ({ unit }))
    );
    const shown = (text: string | null) =>
      (text ?? "").split("\n").filter((l) => l.includes("[id "));
    const found = shown(await readChatsPage({ who: "Test Ana" }, { line }));
    // The messages the name scan over every chat gave: the 1:1 chat whole, her own line in the group.
    expect(found.map((l) => l.slice(l.indexOf(" ") + 1))).toEqual([
      "10:00 Test Ana: Hello there [id a1]",
      "10:05 me: Hi Ana [id a2]",
      "10:06 Test Ana: Taken back (deleted) [id a3]",
      "09:00 Test Ana: I am in [id g1]",
    ]);
    // Today read once, then each chat-day's span once; Zed's own chat never.
    expect(reads).toHaveLength(3);
    const older = shown(
      await readChatsPage(
        { before: "2001-02-02T00:00:00.000Z", who: "Test Ana" },
        { line }
      )
    );
    expect(older.map((l) => l.slice(l.lastIndexOf("[")))).toEqual([
      "[id a1]",
      "[id a2]",
      "[id a3]",
    ]);
    expect(
      shown(await readChatsPage({ who: "+66600000009" }, { line }))
    ).toHaveLength(1);
    expect(await readChatsPage({ who: "Nobody Atall" }, { line })).toContain(
      "No one goes by Nobody Atall"
    );
    // #2607: an address no one goes by points to mail, which chats never hold.
    expect(
      await readChatsPage({ who: "notary@example.com" }, { line })
    ).toContain("for mail, `search` it");
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

/** `events` made into units by the night's own builder, stored and indexed as the watcher indexes them. */
async function indexedFrom(events: SourceEvent[]) {
  const units = messageUnits(events, (await readPeople()).resolve).map(
    (b) => b.unit
  );
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(dirname(INDEX), { recursive: true });
  for (const [day, list] of Map.groupBy(units, (u) => u.date)) {
    writeFileSync(
      join(UNITS, `${day}.jsonl`),
      list.map((u) => `${JSON.stringify(u)}\n`).join("")
    );
  }
  rmSync(INDEX, { force: true });
  await reindex();
}

/** Lines of a `read_chat_history` answer that are messages. */
const messagesIn = (text: string | null) =>
  (text ?? "").split("\n").filter((l) => l.includes("[id "));

test("who: a 1:1 chat-day only he wrote in is theirs (its key names them), and today's message not indexed yet is read too", async () => {
  const people = join(OWNER_DATA_DIR, "truth", "people.yaml");
  const was = await Bun.file(people).text();
  // Test Ana's WhatsApp number, his directory's word: the chat's key names her.
  await Bun.write(
    people,
    was.replace(
      "    name: Test Ana\n",
      '    name: Test Ana\n    handles: { whatsapp: ["+33600000001"] }\n'
    )
  );
  const chat = "33600000001@s.whatsapp.net";
  const mine = (id: string, at: string, text: string): SourceEvent => ({
    at,
    chat,
    fromMe: true,
    id,
    sender: "me",
    source: "whatsapp",
    text,
  });
  const sent = mine("w1", "2026-11-02T09:00:00.000Z", "Are you free Sunday?");
  const today = mine(
    "w2",
    new Date(Date.now() - 60_000).toISOString(),
    "On my way"
  );
  const whatsapp = (from: Date, to?: Date) =>
    [sent, today].filter(
      (e) => e.at >= from.toISOString() && (!to || e.at < to.toISOString())
    );
  try {
    await indexedFrom([sent]);
    const found = messagesIn(
      await readChatsPage({ who: "Test Ana" }, { whatsapp })
    );
    expect(found.map((l) => l.slice(l.lastIndexOf("[")))).toEqual([
      "[id w1]",
      "[id w2]",
    ]);
  } finally {
    await Bun.write(people, was);
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("who: a busy day past the cursor, or in other chats than `chat`, never hides the older messages nor ends the pages early", async () => {
  const say = (day: string, chat: string, n: number): SourceEvent => ({
    at: new Date(
      Date.parse(`2001-02-${day}T10:00:00.000Z`) + n * 1000
    ).toISOString(),
    chat,
    chatName: chat,
    fromMe: false,
    id: `${day}-${chat}-${n}`,
    sender: "Test Ana",
    source: "line",
    text: `message ${n}`,
  });
  // 40 messages in her own chat; the next day, past the cursor, 6 of hers in each of 40 rooms (a round of units, 240 messages).
  const older = Array.from({ length: 40 }, (_, n) => say("01", "ana-room", n));
  const busy = Array.from({ length: 240 }, (_, n) =>
    say("02", `room-${n % 40}`, n)
  );
  const all = [...older, ...busy];
  const line = (from: Date, to?: Date) =>
    all.filter(
      (e) => e.at >= from.toISOString() && (!to || e.at < to.toISOString())
    );
  try {
    await indexedFrom(all);
    const page = await readChatsPage(
      { before: "2001-02-02T09:00:00.000Z", who: "Test Ana" },
      { line }
    );
    expect(messagesIn(page)).toHaveLength(40);
    expect(page).not.toContain("earlier not shown");
    // `chat` with `who` is counted before the page is cut too.
    expect(
      messagesIn(
        await readChatsPage(
          {
            before: "2001-02-03T00:00:00.000Z",
            chat: "ana-room",
            who: "Test Ana",
          },
          { line }
        )
      )
    ).toHaveLength(40);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

/** A LINE message (made-up), `fromMe` when its sender is "me". */
const lineSaid = (
  id: string,
  at: string,
  chat: string,
  sender: string,
  chatName = chat
): SourceEvent => ({
  at,
  chat,
  chatName,
  fromMe: sender === "me",
  id,
  sender,
  source: "line",
  text: `said ${id}`,
});

/** The message ids `readChatsPage` shows for `o`, read from `sources`. */
const idsOf = async (
  o: { chat?: string; who: string },
  sources: Parameters<typeof readChatsPage>[1]
) =>
  messagesIn(await readChatsPage(o, sources)).map((l) =>
    l.slice(l.lastIndexOf("["))
  );

/** A source reading `all` between its bounds. */
const sourceOver =
  (all: SourceEvent[]) =>
  (from: Date, to?: Date): SourceEvent[] =>
    all.filter(
      (e) => e.at >= from.toISOString() && (!to || e.at < to.toISOString())
    );

test("who: a day only he wrote in a LINE room her name names is hers; so is a message he sent today to a number no one is known by", async () => {
  const room = lineSaid(
    "l1",
    "2001-03-01T09:00:00.000Z",
    "!room-ana",
    "me",
    "Test Ana"
  );
  const fresh: SourceEvent = {
    at: new Date(Date.now() - 60_000).toISOString(),
    chat: "+66600000009",
    fromMe: true,
    id: "i1",
    sender: "me",
    source: "imessage",
    text: "Is this the plumber?",
  };
  try {
    await indexedFrom([room]);
    const line = sourceOver([room]);
    const imessage = sourceOver([fresh]);
    expect(
      messagesIn(await readChatsPage({ who: "Test Ana" }, { imessage, line }))
    ).toHaveLength(1);
    expect(
      messagesIn(
        await readChatsPage({ who: "+66600000009" }, { imessage, line })
      )
    ).toHaveLength(1);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("who: when the page's last two messages share an instant, it still looks for an older one and gives the next page", async () => {
  const at = (day: string, s: number) =>
    new Date(
      Date.parse(`2001-02-${day}T10:00:00.000Z`) + s * 1000
    ).toISOString();
  // A round of 40 rooms on the 2nd, 201 messages, the two oldest at one instant; 5 more on the 1st.
  const busy = Array.from({ length: 201 }, (_, n) =>
    lineSaid(`b${n}`, at("02", Math.max(n, 1)), `room-${n % 40}`, "Test Ana")
  );
  const older = Array.from({ length: 5 }, (_, n) =>
    lineSaid(`o${n}`, at("01", n), "ana-room", "Test Ana")
  );
  const line = sourceOver([...older, ...busy]);
  try {
    await indexedFrom([...older, ...busy]);
    const page = await readChatsPage({ who: "Test Ana" }, { line });
    expect(messagesIn(page)).toHaveLength(201);
    expect(page).toContain(
      `(earlier not shown: the same call with \`before\` ${at("02", 1)})`
    );
    expect(
      messagesIn(
        await readChatsPage({ before: at("02", 1), who: "Test Ana" }, { line })
      )
    ).toHaveLength(5);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("who: in a LINE group, a `from` after another member spoke never makes the rest look like her 1:1 chat", async () => {
  const group = [
    lineSaid("g1", "2001-04-01T09:00:00.000Z", "climbing", "Zed Moss"),
    lineSaid("g2", "2001-04-01T10:00:00.000Z", "climbing", "Test Ana"),
    lineSaid("g3", "2001-04-01T10:05:00.000Z", "climbing", "me"),
  ];
  try {
    await indexedFrom(group);
    const found = messagesIn(
      await readChatsPage(
        {
          before: "2001-04-01T12:00:00.000Z",
          from: "2001-04-01T09:30:00.000Z",
          who: "Test Ana",
        },
        { line: sourceOver(group) }
      )
    );
    expect(found.map((l) => l.slice(l.lastIndexOf("[")))).toEqual(["[id g2]"]);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("who: today's 1:1 LINE chat her name titles is hers whole, though Life does not know her handle there", async () => {
  const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const chat = [
    lineSaid("n1", at(3), "!room-new", "@line_u0000000000000001", "Test Ana"),
    lineSaid("n2", at(2), "!room-new", "me", "Test Ana"),
  ];
  try {
    await indexedFrom([]);
    const found = messagesIn(
      await readChatsPage({ who: "Test Ana" }, { line: sourceOver(chat) })
    );
    expect(found.map((l) => l.slice(l.lastIndexOf("[")))).toEqual([
      "[id n1]",
      "[id n2]",
    ]);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("who: a LINE room her name titles where she and a stranger both wrote is no 1:1 chat: only her own words", async () => {
  const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const room = [
    lineSaid("t1", at(4), "!room-mixed", "Test Ana", "Test Ana"),
    lineSaid("t2", at(3), "!room-mixed", "@line_u0000000000000002", "Test Ana"),
    lineSaid("t3", at(2), "!room-mixed", "me", "Test Ana"),
  ];
  try {
    await indexedFrom([]);
    const found = messagesIn(
      await readChatsPage({ who: "Test Ana" }, { line: sourceOver(room) })
    );
    expect(found.map((l) => l.slice(l.lastIndexOf("[")))).toEqual(["[id t1]"]);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("who: a name no one is known by but a chat's title finds that chat, as `chat` reads it, never another or Life's own; `chat` narrows it", async () => {
  const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const all = [
    lineSaid("c1", at(5), "!room-garden", "Zed Moss", "Garden Club"),
    lineSaid("c2", at(4), "!room-garden", "me", "Garden Club"),
    lineSaid("c3", at(3), "!room-chess", "Zed Moss", "Chess"),
    // Life's own chat under the same title: indexed as built here (before the rules), so it must be left out when read.
    lineSaid("c4", at(2), lifeChat() ?? "", "me", "Garden Club"),
  ];
  try {
    await indexedFrom(all);
    const ids = (o: { chat?: string; who: string }) =>
      idsOf(o, { line: sourceOver(all) });
    expect(await ids({ who: "garden club" })).toEqual(["[id c1]", "[id c2]"]);
    expect(await ids({ chat: "!room-chess", who: "garden club" })).toEqual([]);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("who: a title two rooms hold names both, a room once however many days, only the newest five; `chat` is applied before that cap", async () => {
  const day = (n: number) =>
    new Date(Date.now() - n * 86_400_000).toISOString();
  const rooms = [1, 2, 3, 4, 5, 6].map((n) =>
    lineSaid(`r${n}`, day(n), `!room-${n}`, "Zed Moss", "Garden Club")
  );
  // Room 1 has a second day: still one chat, so it takes one of the five slots.
  const all = [
    ...rooms,
    lineSaid("r1b", day(2), "!room-1", "Zed Moss", "Garden Club"),
  ];
  try {
    await indexedFrom(all);
    const ids = (o: { chat?: string; who: string }) =>
      idsOf(o, { line: sourceOver(all) });
    expect(await ids({ who: "garden club" })).toEqual([
      "[id r5]",
      "[id r4]",
      "[id r3]",
      "[id r2]",
      "[id r1b]",
      "[id r1]",
    ]);
    expect(await ids({ chat: "!room-6", who: "garden club" })).toEqual([
      "[id r6]",
    ]);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("who: a title's rooms the call cannot read, or Life's own, never take the five slots from a readable one", async () => {
  const day = (n: number) =>
    new Date(Date.now() - n * 86_400_000).toISOString();
  const said = (
    id: string,
    n: number,
    chat: string,
    source: "line" | "whatsapp"
  ) => ({ ...lineSaid(id, day(n), chat, "Zed Moss", "Garden Club"), source });
  // Five newer LINE rooms, which this call cannot read, and one older WhatsApp room that it can.
  const unreadable = [1, 2, 3, 4, 5].map((n) =>
    said(`u${n}`, n, `!u${n}`, "line")
  );
  const mine = said("w1", 6, "!w1", "whatsapp");
  // Five readable rooms, and Life's own, the newest of all.
  const five = [2, 3, 4, 5, 6].map((n) =>
    said(`f${n}`, n, `!f${n}`, "whatsapp")
  );
  const life = said("l1", 1, lifeChat() ?? "", "whatsapp");
  try {
    await indexedFrom([...unreadable, mine]);
    expect(
      await idsOf({ who: "garden club" }, { whatsapp: sourceOver([mine]) })
    ).toEqual(["[id w1]"]);
    await indexedFrom([...five, life]);
    expect(
      await idsOf(
        { who: "garden club" },
        { whatsapp: sourceOver([...five, life]) }
      )
    ).toEqual(["[id f6]", "[id f5]", "[id f4]", "[id f3]", "[id f2]"]);
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("who: an index from before units.chat answers a title with a retry message, and rebuilds on version mismatch", async () => {
  try {
    await indexedFrom([
      lineSaid(
        "o1",
        new Date().toISOString(),
        "!old",
        "Zed Moss",
        "Garden Club"
      ),
    ]);
    const db = new Database(INDEX);
    db.run("alter table units drop column chat");
    db.run("pragma user_version = 1");
    db.close(true);
    expect(() => readChatsTitled("garden club", ["line"])).toThrow(
      "read again in a minute"
    );
    await reindex();
    expect(
      readChatsTitled("garden club", ["line"]).map((c) => c.key)
    ).toContain("!old");
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("chats keeps both portions of a travel day and excludes instants outside it", async () => {
  const stored = readFileSync(ZONES, "utf8");
  try {
    noteZones([
      { from: "2026-11-01T00:00:00.000Z", tz: "Asia/Bangkok" },
      { from: "2026-11-02T23:00:00.000Z", tz: "Europe/Paris" },
    ]);
    const chat = "travel-test";
    const source = (
      [
        ["2026-11-02T16:59:00.000Z", "previous day"],
        ["2026-11-02T17:10:00.000Z", "first time zone"],
        ["2026-11-03T22:59:00.000Z", "second time zone"],
        ["2026-11-03T23:00:00.000Z", "following day"],
      ] as const
    ).map(([at, text], i) => ({
      at,
      chat,
      fromMe: true,
      id: `line:${i}`,
      sender: "owner",
      source: "line" as const,
      text,
    }));
    const line = (since: Date, before?: Date) =>
      source.filter(
        (e) =>
          e.at >= since.toISOString() &&
          (!before || e.at < before.toISOString())
      );
    const result = await readChatsPage(
      { chat, from: "2026-11-03", to: "2026-11-03" },
      { line }
    );
    expect(result).toContain("first time zone");
    expect(result).toContain("second time zone");
    expect(result).not.toContain("previous day");
    expect(result).not.toContain("following day");
  } finally {
    writeWhole(ZONES, stored);
  }
});

test("a person's chat cursor keeps earlier instants whose local date is later, each once", async () => {
  const saved = readFileSync(ZONES);
  try {
    noteZones([
      { from: "2001-07-01T00:00:00.000Z", tz: "UTC" },
      { from: "2001-07-02T00:50:00.000Z", tz: "Etc/GMT+1" },
    ]);
    const at = "2001-07-02T00:55:00.000Z";
    const all = [
      event("before-rollback", "2001-07-02T00:45:00.000Z"),
      event("in-rollback", "2001-07-02T00:52:00.000Z"),
      event("after-page", "2001-07-02T01:05:00.000Z"),
    ].map((e) => ({
      ...e,
      chat: "ana-room",
      fromMe: false,
      sender: "Test Ana",
    }));
    const units = all.slice(0, 2).map((e, i) => ({
      ...chatDay(910 + i, [e], ["person:test-ana", "person:me"]),
      date: localDate(e.at),
    }));
    expect(units[0]?.date).toBe("2001-07-02");
    expect(localDate(at)).toBe("2001-07-01");
    mkdirSync(UNITS, { recursive: true });
    mkdirSync(dirname(INDEX), { recursive: true });
    for (const unit of units) {
      writeFileSync(
        join(UNITS, `${unit.date}.jsonl`),
        `${JSON.stringify(unit)}\n`
      );
    }
    buildIndex(
      [],
      INDEX,
      {
        corrections: [],
        live: new Set(),
        retired: new Map(),
        standing: new Map(),
      },
      units.map((unit) => ({ unit }))
    );
    const read = (start: Date, end?: Date) =>
      all.filter(
        (e) => e.at >= start.toISOString() && (!end || e.at < end.toISOString())
      );
    const page = await readChatsPage(
      { before: at, who: "Test Ana" },
      { line: read }
    );
    expect(
      messagesIn(page).map((line) => line.slice(line.lastIndexOf("[id ")))
    ).toEqual(["[id before-rollback]", "[id in-rollback]"]);
  } finally {
    writeWhole(ZONES, saved);
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

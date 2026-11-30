import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../core/hash";
import { ShapeReport } from "../core/shape-report";
import { incomingArchived } from "./archived";
import { openWhatsapp, readWhatsapp } from "./whatsapp";
import {
  chatNameOf,
  copyWhatsappExport,
  importWhatsappExports,
  isWhatsappExport,
  parseWhatsappExport,
  readWhatsappExport,
} from "./whatsapp-export";

// Made-up chat exports in the shapes both phones write, and the copies and archive rows they become.

const ME = "Sam Rivera";
const OTHER = "Jane Doe";
const ownerNames = [ME];
/** A wall clock as an instant, with no zone to read: the day he was in is the one the export says. */
const atWall = (day: string, hm: string) => `${day}T${hm}:00.000Z`;
/** The importer's wall clock for a copy: UTC, whenever it was copied. */
const atWallOf = () => atWall;
const read = (text: string, name?: string) =>
  parseWhatsappExport(text, { atWall, name, ownerNames });
const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

const IOS_CHAT = `[10/03/2025, 09:05:03] ${ME}: morning
[10/03/2025, 09:06:00] ${OTHER}: the boiler is broken
still dripping
[10/03/2025, 09:07:10] ${OTHER}: <attached: 00000001-PHOTO-2025-03-10.jpg>
[10/03/2025, 09:08:00] Messages and calls are end-to-end encrypted.
[10/03/2025, 21:05:00] ${OTHER}: image omitted
`;

test("an iPhone export reads: both sides, a continuation, a system line and a placeholder", () => {
  const chat = read(IOS_CHAT, OTHER);
  expect(chat.chatName).toBe(OTHER);
  expect(chat.owner).toBe(ME);
  expect(chat.messages.map((m) => [m.at, m.fromMe, m.sender, m.text])).toEqual([
    ["2025-03-10T09:05:03.000Z", true, "me", "morning"],
    [
      "2025-03-10T09:06:00.000Z",
      false,
      OTHER,
      "the boiler is broken\nstill dripping",
    ],
    [
      "2025-03-10T09:07:10.000Z",
      false,
      OTHER,
      "<attached: 00000001-PHOTO-2025-03-10.jpg>",
    ],
    ["2025-03-10T21:05:00.000Z", false, OTHER, "image omitted"],
  ]);
});

test("an Android export reads: 12h clock, dots, a two-digit year, a system line skipped", () => {
  const chat = read(`25.03.25, 8:17 pm - ${OTHER}: <Media omitted>
25.03.25, 08:18 - ${ME}: on my way
25.03.25, 08:19 - ${OTHER} changed the subject to "Boiler"
`);
  expect(chat.messages.map((m) => [m.at, m.fromMe, m.text])).toEqual([
    ["2025-03-25T20:17:00.000Z", false, "<Media omitted>"],
    ["2025-03-25T08:18:00.000Z", true, "on my way"],
  ]);
});

test("the day and month order comes from the data, else day first", () => {
  expect(read(`03/13/2025, 09:00 - ${OTHER}: hello\n`).messages[0]?.at).toBe(
    "2025-03-13T09:00:00.000Z"
  );
  expect(read(`13/03/2025, 09:00 - ${OTHER}: hello\n`).messages[0]?.at).toBe(
    "2025-03-13T09:00:00.000Z"
  );
  expect(read(`05/03/2025, 09:00 - ${OTHER}: hello\n`).messages[0]?.at).toBe(
    "2025-03-05T09:00:00.000Z"
  );
});

test("the other person is the file's name, else the one other sender", () => {
  expect(read(IOS_CHAT, OTHER).chatName).toBe(OTHER);
  expect(read(IOS_CHAT).chatName).toBe(OTHER);
  expect(chatNameOf(`/tmp/WhatsApp Chat with ${OTHER}.txt`)).toBe(OTHER);
  expect(chatNameOf(`/tmp/WhatsApp Chat - ${OTHER}`)).toBe(OTHER);
  expect(chatNameOf("/tmp/_chat.txt")).toBeUndefined();
});

test("a copy is named by its own bytes and the chat's name, and the same bytes are kept once", () => {
  const dir = tmp("wa-copies-");
  const file = join(dir, `WhatsApp Chat with ${OTHER}.txt`);
  writeFileSync(file, IOS_CHAT);
  const copies = join(dir, "imports", "whatsapp");
  const first = copyWhatsappExport(file, copies);
  expect(first.path).toBe(
    join(copies, `${digest("sha256", IOS_CHAT, 12)} ${OTHER}.txt`)
  );
  expect(first.isNew).toBe(true);
  expect(readdirSync(copies)).toEqual([`${first.hex} ${OTHER}.txt`]);
  const again = copyWhatsappExport(file, copies);
  expect(again).toEqual({ ...first, isNew: false });
  expect(readdirSync(copies)).toHaveLength(1);
});

test("an imported export reads as messages of its chat, never as arrivals", () => {
  const dir = tmp("wa-import-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, `WhatsApp Chat with ${OTHER}.txt`);
  writeFileSync(file, IOS_CHAT);
  const copy = copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const tried = new Set<string>();
  const first = importWhatsappExports(tried, {
    archive,
    atWallOf,
    copies,
    ownerNames,
  });
  expect(first).toEqual({ added: 4, failed: [] });
  expect(tried.has(copy.hex)).toBe(true);

  const messages = readWhatsapp(new Date(0), archive, join(dir, "wa"));
  expect(messages.map((m) => [m.chat, m.fromMe, m.text])).toEqual([
    [`export:${copy.hex}`, true, "morning"],
    [`export:${copy.hex}`, false, "the boiler is broken\nstill dripping"],
    [`export:${copy.hex}`, false, "<attached: 00000001-PHOTO-2025-03-10.jpg>"],
    [`export:${copy.hex}`, false, "image omitted"],
  ]);
  expect(messages[0]?.chatName).toBe(OTHER);
  expect(incomingArchived("whatsapp", "id", undefined, archive).rows).toEqual(
    []
  );

  // A second pass, as a new process reads it: the rows are in, so nothing is added again.
  const second = importWhatsappExports(new Set<string>(), {
    archive,
    atWallOf,
    copies,
    ownerNames,
  });
  expect(second).toEqual({ added: 0, failed: [] });
  expect(readWhatsapp(new Date(0), archive, join(dir, "wa"))).toHaveLength(4);
});

test("a later export of the same chat adds only what is new, its times read in the zone of when it was copied", () => {
  const dir = tmp("wa-twice-");
  const copies = join(dir, "imports", "whatsapp");
  const first = join(dir, "first.txt");
  writeFileSync(first, IOS_CHAT);
  copyWhatsappExport(first, copies);
  // The same chat exported a day later: its old lines again, one new one.
  const later = join(dir, "later.txt");
  writeFileSync(
    later,
    `${IOS_CHAT}[11/03/2025, 08:00:00] ${OTHER}: fixed now\n`
  );
  const copy = copyWhatsappExport(later, copies);
  utimesSync(
    copy.path,
    new Date("2025-03-11T10:00:00Z"),
    new Date("2025-03-11T10:00:00Z")
  );
  const copiedAt: string[] = [];
  const archive = join(dir, "archive");
  const done = importWhatsappExports(new Set<string>(), {
    archive,
    atWallOf: (at) => {
      copiedAt.push(at);
      return atWall;
    },
    copies,
    ownerNames,
  });
  expect(done.added).toBe(5);
  expect(copiedAt).toContain("2025-03-11T10:00:00.000Z");
  expect(
    readWhatsapp(new Date(0), archive, join(dir, "wa")).map((m) => m.text)
  ).toEqual([
    "morning",
    "the boiler is broken\nstill dripping",
    "<attached: 00000001-PHOTO-2025-03-10.jpg>",
    "image omitted",
    "fixed now",
  ]);
});

test("an unrelated chat's archive dates and a shared message do not discard export lines", () => {
  const dir = tmp("wa-cut-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, "chat.txt");
  writeFileSync(file, IOS_CHAT);
  copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const db = openWhatsapp(archive);
  db.run(
    "insert into messages values ('S9', '120@g.us', 'Team', '+6600000001', 'An', 0, '2025-03-10T09:06:00.000Z', 0, 'the boiler is broken' || char(10) || 'still dripping', '', '2025-03-10T09:07:00.000Z')"
  );
  db.close();

  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      ownerNames,
    }).added
  ).toBe(4);
  expect(
    readWhatsapp(new Date(0), archive, join(dir, "wa")).filter((m) =>
      m.chat.startsWith("export:")
    )
  ).toHaveLength(4);
});

test("a verified chat overlap skips exact matches and keeps history missing from the app", () => {
  const dir = tmp("wa-overlap-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, "chat.txt");
  writeFileSync(
    file,
    `[13/03/2025, 09:00:00] ${ME}: earlier in this chat
[13/03/2025, 09:01:00] ${OTHER}: first shared
[13/03/2025, 09:02:00] ${ME}: a gap in the live archive
[13/03/2025, 09:03:00] ${ME}: second shared
[13/03/2025, 09:04:00] ${OTHER}: third shared
`
  );
  copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const db = openWhatsapp(archive);
  const insert = db.prepare(
    "insert into messages values (?, ?, 'Chat', null, null, ?, ?, 0, ?, '', '2025-03-13T09:05:00.000Z')"
  );
  insert.run("other", "111@g.us", 0, "2025-03-12T10:00:00.000Z", "unrelated");
  insert.run("one", "222@g.us", 0, "2025-03-13T09:01:00.500Z", "first shared");
  insert.run("two", "222@g.us", 1, "2025-03-13T09:03:00.500Z", "second shared");
  insert.run(
    "three",
    "222@g.us",
    0,
    "2025-03-13T09:04:00.500Z",
    "third shared"
  );
  db.close();

  expect(
    importWhatsappExports(new Set(), { archive, atWallOf, copies, ownerNames })
      .added
  ).toBe(2);
  expect(
    readWhatsapp(new Date(0), archive, join(dir, "wa"))
      .filter((m) => m.id.startsWith("whatsapp:222@g.us/export:"))
      .map((m) => [m.chatName, m.text])
  ).toEqual([
    ["Chat", "earlier in this chat"],
    ["Chat", "a gap in the live archive"],
  ]);
});

test("a file of no known shape is a shape report, and no copy of it is kept", () => {
  const garbage = "hello there\nthis is not a chat\n";
  expect(() => read(garbage)).toThrow(ShapeReport);
  try {
    read(garbage);
  } catch (error) {
    expect((error as ShapeReport).fields).toEqual({
      counts: { lines: 2 },
      files: [],
      format: "whatsapp-txt",
      keys: [],
    });
  }
  const dir = tmp("wa-garbage-");
  const copies = join(dir, "imports", "whatsapp");
  mkdirSync(copies, { recursive: true });
  const hex = digest("sha256", garbage, 12);
  writeFileSync(join(copies, `${hex}.txt`), garbage);
  const tried = new Set<string>();
  const done = importWhatsappExports(tried, {
    archive: join(dir, "archive"),
    atWallOf,
    copies,
    ownerNames,
  });
  expect(done.added).toBe(0);
  expect(done.failed).toHaveLength(1);
  expect(done.failed[0]).toBeInstanceOf(ShapeReport);
  expect(tried.has(hex)).toBe(true);
});

test("a .txt or a folder holding its chat text is a WhatsApp export, and nothing else is", () => {
  const dir = tmp("wa-is-");
  const folder = join(dir, "WhatsApp Chat with Jane Doe");
  mkdirSync(folder);
  writeFileSync(join(folder, "_chat.txt"), IOS_CHAT);
  expect(isWhatsappExport(folder)).toBe(true);
  expect(isWhatsappExport(join(folder, "_chat.txt"))).toBe(true);
  expect(isWhatsappExport(join(dir, "conversations.json"))).toBe(false);
  expect(isWhatsappExport(join(dir, "nothing-here"))).toBe(false);
  expect(
    readWhatsappExport(folder, { atWall, ownerNames }).messages
  ).toHaveLength(4);
});

/** Each fixture drives normal copy/import against a fresh archive. */
function exportFixture() {
  const dir = tmp("wa-review-");
  const archive = join(dir, "archive");
  const copies = join(dir, "copies");
  const file = join(dir, "_chat.txt");
  const db = openWhatsapp(archive);
  const insert = db.prepare(
    "insert into messages values (?, ?, 'Chat', null, ?, ?, ?, ?, ?, '', 'original')"
  );
  const archived = (
    id: string,
    chat: string,
    time: string,
    text: string,
    name: string | null = ME,
    type = 0
  ) =>
    insert.run(
      id,
      chat,
      name,
      Number(name === ME),
      `2025-03-13T${time}Z`,
      type,
      text
    );
  const copy = (lines: string[]) => {
    writeFileSync(file, `${lines.join("\n")}\n`);
    return copyWhatsappExport(file, copies);
  };
  const load = (tried = new Set<string>()) =>
    importWhatsappExports(tried, { archive, atWallOf, copies, ownerNames })
      .added;
  return { archive, archived, copies, copy, db, load };
}

const line = (time: string, words: string, name = ME) =>
  `[13/03/2025, ${time}] ${name}: ${words}`;

const anchors = ["09:01:00", "09:02:00", "09:03:00"];
const shared = anchors.map((time) => line(time, time));

test("a partial legacy copy keeps its original row and fills only the missing line IDs, even after a clock reinterpretation", () => {
  const f = exportFixture();
  const { hex } = f.copy([
    "03/13/25, 09:01 - Sam Rivera: first",
    "03/13/25, 09:01 - Sam Rivera: second",
    "03/13/25, 09:02 - Sam Rivera: third",
  ]);
  const chat = `export:${hex}`;
  const old = `${chat}/${Date.parse("2025-03-13T04:01:00Z")}/2`;
  f.archived(old, chat, "04:01:00.000", "second");
  expect(f.load()).toBe(2);
  expect(f.load()).toBe(0);
  expect(
    f.db.query("select id, seenAt from messages where id = ?").get(old)
  ).toEqual({ id: old, seenAt: "original" });
  expect(f.db.query("select id from messages order by rowid").values()).toEqual(
    [
      [old],
      [`${chat}/${Date.parse("2025-03-13T09:01:00Z")}/1`],
      [`${chat}/${Date.parse("2025-03-13T09:02:00Z")}/3`],
    ]
  );
  f.db.close();
});

test("the known group sender and exact instant win first; a document filename, other speakers and ambiguous replies survive", () => {
  const f = exportFixture();
  const room = "222@g.us";
  for (const time of anchors) {
    f.archived(time, room, `${time}.000`, time);
  }
  f.archived("reply", room, "09:05:00.000", "yes", OTHER);
  f.archived("near", room, "09:06:01.500", "again", OTHER);
  f.archived("unknown", room, "09:07:00.000", "right", null);
  f.archived("file", room, "09:08:00.000", "notes.pdf", OTHER, 8);
  const b = "Rae Finch";
  f.copy([
    ...shared,
    line("09:05:00", "yes", b),
    line("09:05:00", "yes", OTHER),
    line("09:06:00", "again", OTHER),
    line("09:06:01", "again", OTHER),
    line("09:07:00", "right", b),
    line("09:07:00", "right", OTHER),
    line("09:08:00", "notes.pdf", OTHER),
  ]);
  expect(f.load()).toBe(5);
  expect(
    f.db
      .query(
        "select senderName, at, text from messages where id like 'export:%' order by rowid"
      )
      .values()
  ).toEqual([
    [b, "2025-03-13T09:05:00.000Z", "yes"],
    [OTHER, "2025-03-13T09:06:00.000Z", "again"],
    [b, "2025-03-13T09:07:00.000Z", "right"],
    [OTHER, "2025-03-13T09:07:00.000Z", "right"],
    [OTHER, "2025-03-13T09:08:00.000Z", "notes.pdf"],
  ]);
  f.db.close();
});

test("minute-only lines cover their full written minute including the last, while explicit zero seconds keep second precision", () => {
  const f = exportFixture();
  const lines = [`13/03/25, 08:59 - ${ME}: new words`];
  f.archived("seconds", "222@g.us", "09:00:30.000", "keep this");
  for (const minute of ["09:01", "09:02", "09:03"]) {
    lines.push(`13/03/25, ${minute} - ${ME}: ${minute}`);
    f.archived(minute, "222@g.us", `${minute}:30.000`, minute);
  }
  f.copy(lines);
  expect(f.load()).toBe(1);
  f.copy([line("09:00:00", "keep this"), ...lines]);
  expect(f.load()).toBe(1);
  expect(
    f.db
      .query(
        "select text from messages where id like 'export:%' order by rowid"
      )
      .values()
  ).toEqual([["new words"], ["keep this"]]);
  f.db.close();
});

test("three cumulative copies add 3, 1, 1 across normal imports and process restarts", () => {
  const f = exportFixture();
  const lines = [...shared];
  for (const added of [3, 1, 1]) {
    f.copy(lines);
    expect(f.load()).toBe(added);
    lines.push(
      line(`09:0${lines.length + 1}:00`, `message ${lines.length + 1}`)
    );
  }
  expect(f.load()).toBe(0);
  f.db.close();
});

test("competing live and export chats leave all lines in their own copy", () => {
  const f = exportFixture();
  const imported = f.copy(shared);
  expect(f.load()).toBe(3);
  for (const time of anchors) {
    f.archived(time, "222@g.us", `${time}.000`, time);
  }
  const copy = f.copy([...shared, line("09:04:00", "new")]);
  expect(f.load(new Set([imported.hex]))).toBe(4);
  expect(
    f.db
      .query("select count(*) from messages where chat = ?")
      .values(`export:${copy.hex}`)
  ).toEqual([[4]]);
  f.db.close();
});

test("three copies of a saying at a single source or candidate instant cannot establish a chat", () => {
  for (const sameSource of [true, false]) {
    const f = exportFixture();
    const lines = ["00", "01", "02"].map((ss, i) => {
      f.archived(
        String(i),
        "222@g.us",
        `09:01:${sameSource ? ss : "00"}.000`,
        "ok"
      );
      return line(`09:01:${sameSource ? "00" : ss}`, "ok");
    });
    f.copy(lines);
    expect(f.load()).toBe(3);
    f.db.close();
  }
});

test("an isolated older export row cannot be assigned to a verified chat on a single shared line", () => {
  const f = exportFixture();
  for (const time of anchors) {
    f.archived(time, "222@g.us", `${time}.000`, time);
  }
  const fragment = "export:aaaaaaaaaaaa";
  f.archived(
    `${fragment}/1741856640000/1`,
    fragment,
    "09:04:00.000",
    "also here"
  );
  f.copy([...shared, line("09:04:00", "also here")]);
  expect(f.load()).toBe(1);
  expect(f.load()).toBe(0);
  expect(
    f.db
      .query(
        "select chat from messages where text = 'also here' order by rowid"
      )
      .values()
  ).toEqual([[fragment], ["222@g.us"]]);
  f.db.close();
});

test("generic omissions alone cannot establish a chat, and a verified chat preserves an extra occurrence", () => {
  for (const verified of [false, true]) {
    const f = exportFixture();
    const omitted = anchors.map((t) => line(t, "<Media omitted>"));
    const lines = verified ? [...shared, ...omitted] : omitted;
    f.copy(lines);
    expect(f.load()).toBe(lines.length);
    f.copy([...lines, line("09:01:00", "<Media omitted>")]);
    expect(f.load()).toBe(verified ? 1 : 4);
    f.db.close();
  }
});

test("an unidentified live reply and already retained speakers cannot suppress a third speaker on the next import", () => {
  const f = exportFixture();
  for (const time of anchors) {
    f.archived(time, "222@g.us", `${time}.000`, time);
  }
  f.archived("unknown", "222@g.us", "09:04:00.000", "yes", null);
  const chat = [
    ...shared,
    line("09:04:00", "yes", OTHER),
    line("09:04:00", "yes", "Rae Finch"),
  ];
  f.copy(chat);
  expect(f.load()).toBe(2);
  f.copy([...chat, line("09:04:00", "yes", "Kit Fox")]);
  expect(f.load()).toBe(1);
  expect(
    f.db
      .query("select count(*) from messages where senderName = 'Kit Fox'")
      .values()
  ).toEqual([[1]]);
  f.db.close();
});

test("a live row arriving after its export row cannot cover two identical lines", () => {
  const f = exportFixture();
  for (const time of anchors) {
    f.archived(time, "222@g.us", `${time}.000`, time);
  }
  const reply = line("09:04:00", "twice");
  f.copy([...shared, reply]);
  expect(f.load()).toBe(1);
  f.archived("late", "222@g.us", "09:04:00.000", "twice");
  f.copy([...shared, reply, reply]);
  expect(f.load()).toBe(1);
  expect(f.load()).toBe(0);
  f.db.close();
});

test("legacy cumulative copies prove where their complementary archived lines belong", () => {
  const f = exportFixture();
  const fourth = line("09:04:00", "fourth");
  const a = f.copy(shared);
  const b = f.copy([...shared, fourth]);
  for (const [i, time] of anchors.entries()) {
    f.archived(
      `export:${a.hex}/${Date.parse(`2025-03-13T${time}Z`)}/${i + 1}`,
      `export:${a.hex}`,
      `${time}.000`,
      time
    );
  }
  f.archived(
    `export:${b.hex}/1741856640000/4`,
    `export:${b.hex}`,
    "09:04:00.000",
    "fourth"
  );
  const originals = f.db
    .query("select * from messages order by rowid")
    .values();
  f.copy([...shared, fourth, line("09:05:00", "fifth")]);
  expect(f.load(new Set([a.hex, b.hex]))).toBe(1);
  expect(f.load()).toBe(0);
  expect(
    f.db.query("select * from messages order by rowid limit 4").values()
  ).toEqual(originals);
  expect(
    f.db.query("select chat from messages where text = 'fifth'").values()
  ).toEqual([[`export:${a.hex}`]]);
  f.db.close();
});

test("media versions of one live ID give one anchor, and conflicting edits cannot cover two source lines", () => {
  const f = exportFixture();
  const room = "222@g.us";
  for (const time of anchors) {
    f.archived(time, room, `${time}.000`, time);
  }
  f.db.run(
    "insert into messages select id, chat, chatName, sender, senderName, fromMe, at, type, text, 'downloaded', seenAt from messages where id='09:01:00'"
  );
  f.archived("edited", room, "09:04:00.000", "first version");
  f.archived("edited", room, "09:04:00.000", "second version");
  f.copy([
    ...shared,
    line("09:04:00", "first version"),
    line("09:04:00", "second version"),
  ]);
  expect(f.load()).toBe(2);
  expect(
    f.db
      .query(
        "select text from messages where id like 'export:%' order by rowid"
      )
      .values()
  ).toEqual([["first version"], ["second version"]]);
  f.db.close();
});

test("a live occurrence and the second identical numbered line cover two of three on the next import", () => {
  const f = exportFixture();
  for (const time of anchors) {
    f.archived(time, "222@g.us", `${time}.000`, time);
  }
  const reply = line("09:04:00", "twice");
  f.archived("early", "222@g.us", "09:04:00.000", "twice");
  f.copy([...shared, reply, reply]);
  expect(f.load()).toBe(1);
  f.copy([...shared, reply, reply, reply]);
  expect(f.load()).toBe(1);
  expect(f.load()).toBe(0);
  expect(
    f.db.query("select count(*) from messages where text = 'twice'").values()
  ).toEqual([[3]]);
  f.db.close();
});

test("a chat with only two independent time matches cannot veto three exact anchors", () => {
  const f = exportFixture();
  const seconds = ["00", "01", "10"];
  for (const ss of seconds) {
    f.archived(
      ss,
      "correct",
      `09:00:${ss}.000`,
      ss === "10" ? "other" : "same"
    );
  }
  f.archived("a", "competitor", "09:00:00.000", "same");
  for (const ss of ["09", "10"]) {
    f.archived(ss, "competitor", `09:00:${ss}.000`, "other");
  }
  f.copy([
    ...seconds.map((ss) => line(`09:00:${ss}`, ss === "10" ? "other" : "same")),
    line("09:05:00", "new"),
  ]);
  expect(f.load()).toBe(1);
  expect(
    f.db.query("select chat from messages where text='new'").values()
  ).toEqual([["correct"]]);
  f.db.close();
});

test("a missing copy target reports only its shape, and retries while valid copies commit", () => {
  const f = exportFixture();
  const good = f.copy(shared);
  const words = `${line("09:05:00", "private words")}\n`;
  const bad = digest("sha256", words, 12);
  const target = join(f.copies, "temporary-target");
  symlinkSync(target, join(f.copies, `${bad}.txt`));
  const tried = new Set<string>();
  const load = () =>
    importWhatsappExports(tried, {
      archive: f.archive,
      atWallOf,
      copies: f.copies,
      ownerNames,
    });
  for (const added of [3, 0]) {
    const result = load();
    expect(result.added).toBe(added);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]).toBeInstanceOf(ShapeReport);
    expect(result.failed[0]?.message).not.toContain(f.copies);
    expect(tried).toEqual(new Set([good.hex]));
  }
  writeFileSync(target, words);
  expect(load()).toEqual({ added: 1, failed: [] });
  f.db.close();
});

test("three anchors can require moving an earlier match to its other archived instant", () => {
  const f = exportFixture();
  const rows = [
    ["09:01:00", "09:01:00", "a"],
    ["09:01:00", "09:01:01", "b"],
    ["09:01:01", "09:01:00", "c"],
    ["09:02:00", "09:02:00", "d"],
  ] as const;
  for (const [, time, words] of rows) {
    f.archived(words, "room", `${time}.000`, words);
  }
  f.copy(rows.map(([time, , words]) => line(time, words)));
  expect(f.load()).toBe(0);
  f.db.close();
});

test("an available legacy prefix with only two identifying times cannot join another export chat", () => {
  const f = exportFixture();
  const weak = [...shared.slice(0, 2), line("09:02:30", "image omitted")];
  const old = f.copy(weak);
  const longer = f.copy([...weak, ...shared.slice(2)]);
  const chat = `export:${longer.hex}`;
  for (const [i, time] of anchors.entries()) {
    const number = i === 2 ? 4 : i + 1;
    f.archived(
      `${chat}/${Date.parse(`2025-03-13T${time}Z`)}/${number}`,
      chat,
      `${time}.000`,
      time
    );
  }
  const fragment = `export:${old.hex}`;
  f.archived(
    `${fragment}/1741856550000/3`,
    fragment,
    "09:02:30.000",
    "image omitted"
  );
  f.copy([...weak, ...shared.slice(2), line("09:04:00", "new")]);
  expect(f.load(new Set([old.hex, longer.hex]))).toBe(2);
  expect(
    f.db
      .query(
        "select chat from messages where text='image omitted' order by rowid"
      )
      .values()
  ).toEqual([[fragment], [chat]]);
  f.db.close();
});

test("a clock conversion failure is local to its copy, while a failed archive insert still throws", () => {
  const f = exportFixture();
  const good = f.copy(shared);
  const other = f.copy([line("09:05:00", "later")]);
  const tried = new Set<string>();
  const result = importWhatsappExports(tried, {
    archive: f.archive,
    atWallOf: () => (day, hm) => (hm === "09:05" ? "invalid" : atWall(day, hm)),
    copies: f.copies,
    ownerNames,
  });
  expect(result.added).toBe(3);
  expect(result.failed.map((e) => e.fields.counts)).toEqual([
    { invalidTime: 1 },
  ]);
  expect(tried).toEqual(new Set([good.hex]));
  f.db.run(
    "create trigger fail_insert before insert on messages begin select raise(abort, 'write failed'); end"
  );
  expect(() => f.load(tried)).toThrow("write failed");
  expect(tried.has(other.hex)).toBe(false);
  f.db.run("drop trigger fail_insert");
  expect(f.load(tried)).toBe(1);
  f.db.close();
});

test("without the original numbered copy, a live row and an indistinguishable export row may be the same occurrence", () => {
  const f = exportFixture();
  for (const time of anchors) {
    f.archived(time, "room", `${time}.000`, time);
  }
  for (const id of ["live", "export:aaaaaaaaaaaa/1741856640000/5"]) {
    f.archived(id, "room", "09:04:00.000", "again");
  }
  const reply = line("09:04:00", "again");
  f.copy([...shared, reply, reply, reply]);
  expect(f.load()).toBe(2);
  expect(f.load()).toBe(0);
  f.db.close();
});

import { Database } from "bun:sqlite";
import { describe, expect, it, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readdir, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { explainedOf } from "../../test-data/query-plan-fixture";
import { openBridged } from "../archive/archive-store";
import { incomingArchived } from "../archive/archived";
import { readBridged } from "../bridges/bridged-reads";
import { networkNamed } from "../shared/networks";
import {
  decoded,
  isInstagramExport,
  MAX_JSON,
  readExportChatParts,
} from "./instagram-export";
import {
  copyInstagramExport,
  INSTAGRAM_HELD_PAGE,
  portalsOf,
  readHeld,
} from "./instagram-export-copy";

const INSTAGRAM = networkNamed("instagram");
const ME = "Sam Rivera";
const T = Date.parse("2025-03-10T09:00:00.000Z");
/** A string as Meta's export writes it: each UTF-8 byte as one character. */
const garbled = (s: string) => Buffer.from(s, "utf8").toString("latin1");
const said = (sender: string, ms: number, more: object) => ({
  sender_name: sender,
  timestamp_ms: ms,
  ...more,
});

/** A made-up export: `chats` by folder name, each a list of messages with the other person's name. */
function exportOf(
  chats: Record<string, { other: string; messages: object[] }>
) {
  const root = mkdtempSync(join(tmpdir(), "ig-export-"));
  for (const [name, c] of Object.entries(chats)) {
    const dir = join(root, "your_instagram_activity/messages/inbox", name);
    mkdirSync(join(dir, "photos"), { recursive: true });
    writeFileSync(
      join(dir, "message_1.json"),
      JSON.stringify({
        // Newest first, as the export writes them.
        messages: c.messages.toReversed(),
        participants: [{ name: garbled(c.other) }, { name: ME }],
        title: garbled(c.other),
      })
    );
  }
  return root;
}
const chatDir = (root: string, name: string) =>
  join(root, "your_instagram_activity/messages/inbox", name);
const dirs = () => ({
  archive: mkdtempSync(join(tmpdir(), "ig-archive-")),
  bridges: mkdtempSync(join(tmpdir(), "ig-bridges-")),
});

const ANA = [
  said("Ana LÃ³pez", T, { content: garbled("Café at 5? \u{1F600}") }),
  said(ME, T + 1000, { content: "Liked a message" }),
  said(ME, T + 2000, {}),
  said(ME, T + 3000, {
    content: "Sam Rivera sent an attachment.",
    share: { link: "https://example.com/reel/1" },
  }),
  said("Ana LÃ³pez", T + 4000, {
    call_duration: 60,
    content: "Ana LÃ³pez started a video chat",
  }),
  said("Ana LÃ³pez", T + 64_000, {
    call_duration: 0,
    content: "Video chat ended",
  }),
  said(ME, T + 70_000, {
    photos: [
      { uri: "your_instagram_activity/messages/inbox/ana_10001/photos/a.jpg" },
      { uri: "../../../outside/secret.jpg" },
      {
        uri: "your_instagram_activity/messages/inbox/ana_10001/photos/link.jpg",
      },
    ],
  }),
];
const BEN = [said("Ben Ito", T + 500, { content: "hello" })];

function anaAndBen() {
  const root = exportOf({
    ana_10001: { messages: ANA, other: "Ana López" },
    ben_10002: { messages: BEN, other: "Ben Ito" },
    // A folder with no id is no chat.
    notes: { messages: BEN, other: "Nobody" },
  });
  writeFileSync(join(chatDir(root, "ana_10001"), "photos/a.jpg"), "jpeg");
  // A link is not a file of the export, whatever it points at.
  const outside = join(root, "outside.jpg");
  writeFileSync(outside, "private");
  symlinkSync(outside, join(chatDir(root, "ana_10001"), "photos/link.jpg"));
  return root;
}

test("an export's chat parts are read as what each message is worth: words decoded, reactions and empty messages dropped, a share its link, a call a notice, files by their name in the chat's own folder", () => {
  expect(decoded(garbled("déjà \u{1F600}"))).toBe("déjà \u{1F600}");
  const root = anaAndBen();
  // Words that were written right (bytes that are no UTF-8) are kept as they are.
  expect(decoded("caf\u00E9")).toBe("caf\u00E9");
  expect(isInstagramExport(root)).toBe(true);
  const parts = [...readExportChatParts(root)];
  expect(parts.map((c) => [c.id, c.title])).toStrictEqual([
    ["10001", "Ana López"],
    ["10002", "Ben Ito"],
  ]);
  const [ana] = parts;
  expect(ana?.messages.map((m) => [m.ms - T, m.isCall, m.text])).toStrictEqual([
    [0, false, "Café at 5? \u{1F600}"],
    [3000, false, "https://example.com/reel/1"],
    [4000, true, "Ana López started a video chat"],
    [64_000, true, "Video chat ended"],
    [70_000, false, ""],
  ]);
  // The photo the folder holds has its place; a name from another path and a link have none.
  expect(
    ana?.messages
      .at(-1)
      ?.files.map((f) => [
        f.name,
        f.mimeType,
        f.from !== undefined && f.from !== "",
      ])
  ).toStrictEqual([
    ["a.jpg", "image/jpeg", true],
    ["secret.jpg", "image/jpeg", false],
    ["link.jpg", "image/jpeg", false],
  ]);
});

test("an export is copied once: a second import adds nothing, its rows are read before the cutover and are no arrival, its files cloned", () => {
  const { archive, bridges } = dirs();
  const root = anaAndBen();
  const now = Date.parse("2026-11-12T00:00:00.000Z");
  // Life's own copy began long after these messages: what a bridge backfills from before it is never read.
  const db = openBridged("instagram", archive);
  db.run("insert into cutover values ('2026-10-29T00:00:00.000Z')");
  db.close();
  const dry = copyInstagramExport(root, { archive, bridges, dry: true, now });
  expect(dry).toMatchObject({
    added: 6,
    chats: 2,
    duplicates: 0,
    files: { kept: 1, missing: 2 },
    photos: 1,
  });
  // A dry run writes nothing.
  expect(
    readBridged(INSTAGRAM, new Date(0), undefined, { archive })
  ).toStrictEqual([]);
  expect(copyInstagramExport(root, { archive, bridges, now })).toStrictEqual(
    dry
  );
  // A second run adds nothing, and still says the export's span: what a stopped import left is described and collected.
  expect(copyInstagramExport(root, { archive, bridges, now })).toMatchObject({
    added: 0,
    duplicates: 6,
    first: new Date(T).toISOString(),
    last: new Date(T + 70_000).toISOString(),
    otherNames: 0,
  });
  const read = readBridged(INSTAGRAM, new Date(0), undefined, { archive });
  // With no bridge and no earlier copy, a chat is named by its export id and a person by their name.
  expect(read.map((e) => [e.chat, e.sender, e.text])).toStrictEqual([
    ["10001", "Ana López", "Café at 5? \u{1F600}"],
    ["10002", "Ben Ito", "hello"],
    ["10001", "me", "https://example.com/reel/1"],
    ["10001", "Ana López", "Ana López started a video chat"],
    ["10001", "me", ""],
  ]);
  // The start and its end are one call of a minute.
  expect(read[3]?.phoneCall).toStrictEqual({
    seconds: 60,
    until: "2025-03-10T09:01:04.000Z",
    video: true,
  });
  const [kept, ...tags] = read[4]?.files ?? [];
  expect(kept?.ref).toBe(`instagram:export:10001/${T + 70_000}/1`);
  expect(kept?.path).toBe(join(archive, "media/instagram/export/10001/a.jpg"));
  expect(existsSync(kept?.path ?? "")).toBe(true);
  expect(tags.map((f) => f.path)).toStrictEqual([undefined, undefined]);
  expect(
    incomingArchived("instagram", "eventId", undefined, archive).rows
  ).toStrictEqual([]);
});

test("a chat lands where the archive already holds it: the bridge's room by the chat's id, else the chat sharing its instants; what is held is not doubled", () => {
  const { archive, bridges } = dirs();
  const root = exportOf({
    ana_10001: {
      messages: [0, 1, 2, 3, 4].map((i) =>
        said(i % 2 ? ME : "Ana", T + i * 60_000, { content: `m${i}` })
      ),
      other: "Ana",
    },
    ben_10002: { messages: BEN, other: "Ben Ito" },
  });
  // The bridge knows Ben's chat by ID. An earlier archive holds four of Ana's five messages in a separate chat.
  // Its fourth message has a slightly later timestamp.
  mkdirSync(join(bridges, "instagram"));
  const bridge = new Database(join(bridges, "instagram/instagram.db"));
  bridge.run(
    "create table portal (mxid text, other_user_id text, metadata text)"
  );
  bridge.run(
    `insert into portal values ('!ben:life.local', '777', '{"igid":"10002"}')`
  );
  bridge.close();
  const db = openBridged("instagram", archive);
  for (const i of [0, 1, 2, 3]) {
    db.run(
      `insert into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
       values (?, ?, '!other:archive.example', 'Ana', '555', 'Ana', ?, ?, 'TEXT', ?, 0, '2026-10-01T00:00:00.000Z')`,
      [
        i,
        `$e${i}`,
        i % 2,
        new Date(T + i * 60_000 + (i === 3 ? 900 : 0)).toISOString(),
        `m${i}`,
      ]
    );
  }
  db.close();
  expect(copyInstagramExport(root, { archive, bridges })).toMatchObject({
    added: 2,
    duplicates: 4,
  });
  const added = readBridged(INSTAGRAM, new Date(0), undefined, {
    archive,
  }).filter(
    (e) => e.id.endsWith(String(T + 4 * 60_000)) || e.chat === "!ben:life.local"
  );
  // Ana's fifth message keeps the archived sender and chat. Ben's uses his current bridge ID and room.
  expect(added.map((e) => [e.chat, e.sender, e.text])).toStrictEqual([
    ["!ben:life.local", "777", "hello"],
    ["!other:archive.example", "555", "m4"],
  ]);
});

test("an export that does not say whose a message is is refused: no single name in every chat, or a third name in a chat of two", () => {
  const one = exportOf({ ana_10001: { messages: BEN, other: "Ana" } });
  expect(() => copyInstagramExport(one, { ...dirs(), dry: true })).toThrow(
    "does not say whose it is"
  );
  // Ben's message sits in Ana's chat: his own older name, or hers.
  const renamed = exportOf({
    ana_10001: { messages: BEN, other: "Ana" },
    ben_10002: { messages: BEN, other: "Ben Ito" },
  });
  expect(
    copyInstagramExport(renamed, { ...dirs(), dry: true }).otherNames
  ).toBe(1);
  expect(() => copyInstagramExport(renamed, dirs())).toThrow(
    "neither person's"
  );
});

test("two chats with a file of the same millisecond keep two files", () => {
  const { archive, bridges } = dirs();
  const photo = (chat: string) =>
    said(ME, T, {
      photos: [
        { uri: `your_instagram_activity/messages/inbox/${chat}/photos/p.jpg` },
      ],
    });
  const root = exportOf({
    ana_10001: { messages: [photo("ana_10001")], other: "Ana" },
    ben_10002: { messages: [photo("ben_10002")], other: "Ben Ito" },
  });
  for (const chat of ["ana_10001", "ben_10002"]) {
    writeFileSync(join(chatDir(root, chat), "photos/p.jpg"), chat);
  }
  copyInstagramExport(root, { archive, bridges });
  expect(
    readBridged(INSTAGRAM, new Date(0), undefined, { archive }).flatMap((e) =>
      (e.files ?? []).map((f) => f.ref)
    )
  ).toStrictEqual([
    `instagram:export:10001/${T}/1`,
    `instagram:export:10002/${T}/1`,
  ]);
});

describe("capture-bounded-ingest", () => {
  it("held Instagram rows are released between SQL pages", () => {
    const { archive } = dirs();
    const db = openBridged("instagram", archive);
    db.run(
      `with recursive ids(id) as (select 1 union all select id + 1 from ids where id < ?)
      insert into messages (chat, id, eventId, at, seenAt, text, fromMe, sender, type, deleted)
      select 'chat', id, 'export:' || id, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'words', 0, 'other', 'm.text', 0 from ids`,
      [INSTAGRAM_HELD_PAGE + 1]
    );
    const rows = readHeld(archive, { chat: "chat" });
    try {
      const first = rows.next();
      expect(first.done === false ? first.value.text : undefined).toBe("words");
      db.run(
        `insert into messages (chat, id, eventId, at, seenAt, text, fromMe, sender, type, deleted)
        values ('chat', ?, 'export:last', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'words', 0, 'other', 'm.text', 0)`,
        [INSTAGRAM_HELD_PAGE + 2]
      );
      expect(Array.from(rows)).toHaveLength(INSTAGRAM_HELD_PAGE + 1);
    } finally {
      db.close();
    }
  });
});

describe("capture-bounded-ingest import matching", () => {
  it("scans global instants once and searches candidate chats through their chat/time index", () => {
    const { archive, bridges } = dirs();
    const db = openBridged("instagram", archive);
    db.run(
      `with recursive ids(id) as (select 1 union all select id + 1 from ids where id < ?)
      insert into messages (chat, id, eventId, at, seenAt, text, fromMe, sender, type, deleted)
      select 'unrelated', id, 'export:' || id, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'unrelated', 0, 'other', 'm.text', 0 from ids`,
      [INSTAGRAM_HELD_PAGE * 2 + 1]
    );
    db.close();
    const source = exportOf(
      Object.fromEntries([
        [
          "ana_10001",
          { other: "Ana", messages: [said("Ana", T, { content: "hello" })] },
        ],
        [
          "ben_10002",
          {
            other: "Ben",
            messages: [said("Ben", T + 1, { content: "hello" })],
          },
        ],
      ])
    );
    const queries = explainedOf(() => {
      expect(
        copyInstagramExport(source, { archive, bridges, dry: true }).added
      ).toBe(2);
    });
    expect(
      queries
        .filter((q) => q.sql.includes("where m.rowid >"))
        .reduce((n, q) => n + (q.runs ?? 0), 0)
    ).toBe(Math.ceil((INSTAGRAM_HELD_PAGE * 2 + 1) / INSTAGRAM_HELD_PAGE) + 1);
    expect(
      queries
        .flatMap((q) => q.plan)
        .some((step) => step.includes("messages_by_chat_at"))
    ).toBe(true);
  });
});

describe("capture-bounded-ingest Instagram replay", () => {
  const many = INSTAGRAM_HELD_PAGE * 2 + 1;
  const growthExport = (): string =>
    exportOf(
      Object.fromEntries([
        [
          "ana_10001",
          {
            other: "Ana",
            messages: Array.from({ length: many }, (_, i) =>
              said("Ana", T + i, { content: String(i) })
            ),
          },
        ],
        [
          "ben_10002",
          { other: "Ben", messages: [said("Ben", T, { content: "Ben" })] },
        ],
      ])
    );
  it("rolls back the first batch when a later one fails and retries all rows exactly once", () => {
    const options = dirs();
    const folder = growthExport();
    const db = openBridged("instagram", options.archive);
    db.run(
      `create trigger interrupt_import before insert on messages when new.id=${T + INSTAGRAM_HELD_PAGE} begin select raise(abort,'later batch'); end`
    );
    expect(() => copyInstagramExport(folder, options)).toThrow("later batch");
    expect(db.query("select count(*) as n from messages").get()).toStrictEqual({
      n: 0,
    });
    db.run("drop trigger interrupt_import");
    db.close();
    expect(copyInstagramExport(folder, options).added).toBe(many + 1);
    expect(copyInstagramExport(folder, options).added).toBe(0);
  });
});

describe("capture-export-compatibility", () => {
  const repeated = async (): Promise<{ root: string; file: string }> => {
    const root = anaAndBen();
    const dir = join(
      root,
      "your_instagram_activity/messages/message_requests/also_10001"
    );
    await mkdir(dir, { recursive: true });
    const file = join(dir, "message_1.json");
    await writeFile(
      file,
      JSON.stringify({
        messages: BEN,
        participants: [{ name: ME }],
        title: "Other copy",
      })
    );
    return { root, file };
  };
  it("keeps the first folder at the last occurrence's position in the archive", async () => {
    const { root } = await repeated();
    const { archive, bridges } = dirs();
    expect([...readExportChatParts(root)].map((c) => c.title)).toStrictEqual([
      "Ben Ito",
      "Ana López",
    ]);
    copyInstagramExport(root, { archive, bridges });
    const db = openBridged("instagram", archive);
    try {
      expect(
        db.query("select chat from messages order by rowid").values().flat()
      ).toStrictEqual(["10002", "10001", "10001", "10001", "10001", "10001"]);
    } finally {
      db.close();
    }
    expect(copyInstagramExport(root, { archive, bridges }).added).toBe(0);
  });
  it("rejects oversized or malformed requests even when the inbox copy wins, before writing", async () => {
    const { root, file } = await repeated();
    const { archive, bridges } = dirs();
    const copy = (): ReturnType<typeof copyInstagramExport> =>
      copyInstagramExport(root, { archive, bridges });
    const over = MAX_JSON + 1;
    await truncate(file, over);
    expect(copy).toThrow("too large to be a chat");
    await writeFile(file, "{}");
    expect(copy).toThrow();
    expect(await readdir(archive)).toStrictEqual([]);
  });
});

test("portalsOf keys numeric and string metadata igid values as strings", () => {
  const bridges = mkdtempSync(join(tmpdir(), "portals-igid-"));
  try {
    const dir = join(bridges, "instagram");
    mkdirSync(dir, { recursive: true });
    const db = new Database(join(dir, "instagram.db"));
    db.run(
      "create table portal (mxid text, other_user_id text, metadata text)"
    );
    db.run(
      "insert into portal (mxid, other_user_id, metadata) values (?, ?, ?), (?, ?, ?)",
      [
        "!num:life.local",
        "ig-num",
        JSON.stringify({ igid: 10_002 }),
        "!str:life.local",
        "ig-str",
        JSON.stringify({ igid: "20003" }),
      ]
    );
    db.close();
    const portals = portalsOf("instagram", bridges);
    expect(portals.get("10002")).toEqual({
      other: "ig-num",
      room: "!num:life.local",
    });
    expect(portals.get("20003")).toEqual({
      other: "ig-str",
      room: "!str:life.local",
    });
  } finally {
    rmSync(bridges, { force: true, recursive: true });
  }
});

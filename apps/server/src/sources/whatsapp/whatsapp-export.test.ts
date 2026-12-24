import { describe, expect, test as it, spyOn } from "bun:test";
import { mkdtempSync } from "node:fs";
import { mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { digest } from "../../core/hash";
import { ShapeReport } from "../../core/shape-report";
import { openWhatsapp, withWhatsappArchive } from "../archive/archive-store";
import { whatsappExportNameOf } from "../archive/archived";
import { readWhatsapp } from "./whatsapp";
import { incomingWhatsapp } from "./whatsapp-bridge";
import {
  EXPORT_BATCH_BYTES,
  EXPORT_BATCH_MESSAGES,
  importWhatsappExports,
  parseWhatsappExport,
  readWhatsappExport,
} from "./whatsapp-export";
import { copyWhatsappExport } from "./whatsapp-export-copy";
import { exportChatNameOf, isWhatsappExport } from "./whatsapp-export-files";

// Made-up chat exports in the shapes both phones write, and the copies and archive rows they become.

const ME = "Sam Rivera";
const OTHER = "Jane Doe";
const ownerNames: string[] = [ME];
/** A wall clock as an instant, with no zone to read: the day he was in is the one the export says. */
const atWall = (day: string, hm: string): string => `${day}T${hm}:00.000Z`;
/** The importer's wall clock for a copy: UTC, whenever it was copied. */
const atWallOf = (): typeof atWall => atWall;
const read = (text: string, name?: string) =>
  parseWhatsappExport(text, { atWall, name, ownerNames });
const tmp = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));

const RETRY_MESSAGE_COUNT = 3;
const LONG_TEXT_BYTES = 10_000;
const COPY_ID_LENGTH = 12;
const SECOND_COMMIT = 2;
const EXPECTED_CHAT_MESSAGES = 4;
const IOS_CHAT = `[10/03/2025, 09:05:03] ${ME}: morning
[10/03/2025, 09:06:00] ${OTHER}: the boiler is broken
still dripping
[10/03/2025, 09:07:10] ${OTHER}: <attached: 00000001-PHOTO-2025-03-10.jpg>
[10/03/2025, 09:08:00] Messages and calls are end-to-end encrypted.
[10/03/2025, 21:05:00] ${OTHER}: image omitted
`;

it("an iPhone export reads: both sides, a continuation, a system line and a placeholder", () => {
  const chat = read(IOS_CHAT, OTHER);
  expect(chat.chatName).toBe(OTHER);
  expect(chat.owner).toBe(ME);
  expect(
    chat.messages.map((m) => [m.at, m.fromMe, m.sender, m.text])
  ).toStrictEqual([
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

it("an Android export reads: 12h clock, dots, a two-digit year, a system line skipped", () => {
  const chat = read(`25.03.25, 8:17 pm - ${OTHER}: <Media omitted>
25.03.25, 08:18 - ${ME}: on my way
25.03.25, 08:19 - ${OTHER} changed the subject to "Boiler"
`);
  expect(chat.messages.map((m) => [m.at, m.fromMe, m.text])).toStrictEqual([
    ["2025-03-25T20:17:00.000Z", false, "<Media omitted>"],
    ["2025-03-25T08:18:00.000Z", true, "on my way"],
  ]);
});

it("the day and month order comes from the data, else day first", () => {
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

it("the other person is the file's name, else the one other sender", () => {
  expect(read(IOS_CHAT, OTHER).chatName).toBe(OTHER);
  expect(read(IOS_CHAT).chatName).toBe(OTHER);
  expect(exportChatNameOf(`/tmp/WhatsApp Chat with ${OTHER}.txt`)).toBe(OTHER);
  expect(exportChatNameOf(`/tmp/WhatsApp Chat - ${OTHER}`)).toBe(OTHER);
  expect(exportChatNameOf("/tmp/_chat.txt")).toBeUndefined();
});

it("a copy is named by its own bytes and the chat's name, and the same bytes are kept once", async () => {
  const dir = tmp("wa-copies-");
  const file = join(dir, `WhatsApp Chat with ${OTHER}.txt`);
  await writeFile(file, IOS_CHAT);
  const copies = join(dir, "imports", "whatsapp");
  const first = copyWhatsappExport(file, copies);
  expect(first.path).toBe(
    join(copies, `${digest("sha256", IOS_CHAT, 12)} ${OTHER}.txt`)
  );
  expect(first.isNew).toBe(true);
  expect(await readdir(copies)).toStrictEqual([`${first.hex} ${OTHER}.txt`]);
  const again = copyWhatsappExport(file, copies);
  expect(again).toStrictEqual({ ...first, isNew: false });
  expect(await readdir(copies)).toHaveLength(1);
});

it("an imported export reads as messages of its chat, never as arrivals", async () => {
  const dir = tmp("wa-import-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, `WhatsApp Chat with ${OTHER}.txt`);
  await writeFile(file, IOS_CHAT);
  const copy = copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const tried = new Set<string>();
  const first = importWhatsappExports(tried, {
    archive,
    atWallOf,
    copies,
    ownerNames,
  });
  expect(first).toStrictEqual({ added: 4, failed: [], left: 0 });
  expect(tried.has(copy.hex)).toBe(true);

  const messages = readWhatsapp(new Date(0), undefined, {
    archive,
    whatsapp: join(dir, "wa"),
  });
  expect(messages.map((m) => [m.chat, m.fromMe, m.text])).toStrictEqual([
    [`export:${copy.hex}`, true, "morning"],
    [`export:${copy.hex}`, false, "the boiler is broken\nstill dripping"],
    [`export:${copy.hex}`, false, "<attached: 00000001-PHOTO-2025-03-10.jpg>"],
    [`export:${copy.hex}`, false, "image omitted"],
  ]);
  expect(messages[0]?.chatName).toBe(OTHER);
  expect(incomingWhatsapp(undefined, archive).rows).toStrictEqual([]);

  // A second pass, as a new process reads it: the rows are in, so nothing is added again.
  const second = importWhatsappExports(new Set<string>(), {
    archive,
    atWallOf,
    copies,
    ownerNames,
  });
  expect(second).toStrictEqual({ added: 0, failed: [], left: 0 });
  expect(
    readWhatsapp(new Date(0), undefined, {
      archive,
      whatsapp: join(dir, "wa"),
    })
  ).toHaveLength(4);
});

it("a later export of the same chat adds only what is new, its times read in the zone of when it was copied", async () => {
  const dir = tmp("wa-twice-");
  const copies = join(dir, "imports", "whatsapp");
  const first = join(dir, "WhatsApp Chat with Åsa Vale.txt");
  await writeFile(first, IOS_CHAT);
  copyWhatsappExport(first, copies);
  // The same chat exported a day later: its old lines again, one new one.
  const later = first;
  await writeFile(
    later,
    `${IOS_CHAT}[11/03/2025, 08:00:00] ${OTHER}: fixed now\n`
  );
  const copy = copyWhatsappExport(later, copies);
  await utimes(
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
    windows: false,
    ownerNames,
  });
  expect(done.added).toBe(5);
  expect(copiedAt).toContain("2025-03-11T10:00:00.000Z");
  expect(
    readWhatsapp(new Date(0), undefined, {
      archive,
      whatsapp: join(dir, "wa"),
    }).map((m) => m.text)
  ).toStrictEqual([
    "morning",
    "the boiler is broken\nstill dripping",
    "<attached: 00000001-PHOTO-2025-03-10.jpg>",
    "image omitted",
    "fixed now",
  ]);
});

it("only messages before the archive's earliest copied message are written", async () => {
  const dir = tmp("wa-cut-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, "chat.txt");
  await writeFile(file, IOS_CHAT);
  copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const db = openWhatsapp(archive);
  db.run(
    "insert into messages values ('S9', '120@g.us', 'Jane Doe', '+6600000001', 'An', 0, '2025-03-10T09:06:30.000Z', 0, 'live', '', '2025-03-10T09:07:00.000Z')"
  );
  db.close();

  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    }).added
  ).toBe(2);
  expect(
    readWhatsapp(new Date(0), undefined, {
      archive,
      whatsapp: join(dir, "wa"),
    }).map((m) => m.text)
  ).toStrictEqual(["morning", "the boiler is broken\nstill dripping", "live"]);
});

it("whatsapp-export-unheld-chat: a chat the archive doesn't hold is imported whole, whatever older chat it holds", async () => {
  const dir = tmp("wa-unheld-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, "chat.txt");
  await writeFile(file, IOS_CHAT);
  copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const db = openWhatsapp(archive);
  db.run(
    "insert into messages values ('S9', '120@g.us', 'Team', '+6600000001', 'An', 0, '2019-03-10T09:06:30.000Z', 0, 'live', '', '2019-03-10T09:07:00.000Z')"
  );
  db.close();

  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    })
  ).toMatchObject({ added: 4, left: 0 });
});

it("whatsapp-export-bridge-tag: a chat the bridge named with its tag is the export's chat, however short its lines", async () => {
  const dir = tmp("wa-tagged-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, "chat.txt");
  await writeFile(file, IOS_CHAT);
  copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const db = openWhatsapp(archive);
  db.run(
    "insert into messages values ('S9', '66@s.whatsapp.net', 'Jane Doe (WA)', '+6600000001', 'Jane', 0, '2025-03-01T09:00:00.000Z', 0, 'ok', '', '2025-03-10T09:07:00.000Z')"
  );
  db.close();

  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    })
  ).toMatchObject({ added: 0, left: 4 });
});

it("whatsapp-export-other-network-tag: a chat named Ana (LINE) never matches an export named Ana", async () => {
  const dir = tmp("wa-other-tag-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, "WhatsApp Chat with Ana.txt");
  await writeFile(
    file,
    `[10/03/2025, 09:05:00] ${ME}: Hey\n[10/03/2025, 09:06:00] Ana: Hi\n`
  );
  copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const db = openWhatsapp(archive);
  db.run(
    "insert into messages values ('S9', '66800000001@s.whatsapp.net', 'Ana (LINE)', '+66800000001', 'Ana', 0, '2025-03-01T09:00:00.000Z', 0, 'ok', '', '2025-03-10T09:07:00.000Z')"
  );
  db.close();

  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    })
  ).toMatchObject({ added: 2, left: 0 });
});

it("whatsapp-export-phone-tag: +66800000000 (WA) still matches +66 80 000 0000", async () => {
  const dir = tmp("wa-phone-tag-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, "WhatsApp Chat with +66 80 000 0000.txt");
  await writeFile(
    file,
    `[10/03/2025, 09:05:00] ${ME}: Hey\n[10/03/2025, 09:06:00] +66 80 000 0000: Hi\n`
  );
  copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const db = openWhatsapp(archive);
  db.run(
    "insert into messages values ('S9', '999@lid', '+66800000000 (WA)', '+66800000000', 'Peer', 0, '2025-03-01T09:00:00.000Z', 0, 'ok', '', '2025-03-10T09:07:00.000Z')"
  );
  db.close();

  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    })
  ).toMatchObject({ added: 0, left: 2 });
});

it("whatsapp-export-phone-jid: a phone-named export matches a copied chat keyed by that JID even when renamed", async () => {
  const dir = tmp("wa-phone-jid-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, "WhatsApp Chat with +66 80 000 0000.txt");
  await writeFile(
    file,
    `[10/03/2025, 09:05:00] ${ME}: Hey\n[10/03/2025, 09:06:00] +66 80 000 0000: Hi\n`
  );
  copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const db = openWhatsapp(archive);
  db.run(
    "insert into messages values ('S9', '66800000000@s.whatsapp.net', 'Saved Person', '+66800000000', 'Saved Person', 0, '2025-03-01T09:00:00.000Z', 0, 'ok', '', '2025-03-10T09:07:00.000Z')"
  );
  db.close();

  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    })
  ).toMatchObject({ added: 0, left: 2 });
});

it("whatsapp-export-direction-marks-dedupe: two exports of one number-named chat with invisible direction marks are imported once", async () => {
  const dir = tmp("wa-dir-marks-");
  const copies = join(dir, "imports", "whatsapp");
  const archive = join(dir, "archive");
  const plain = join(dir, "WhatsApp Chat with +66 80 000 0000.txt");
  const marked = join(
    dir,
    "WhatsApp Chat with \u202a+66 80 000 0000\u202c.txt"
  );
  await writeFile(
    plain,
    `[10/03/2025, 09:05:00] ${ME}: Hello\n[10/03/2025, 09:06:00] +66 80 000 0000: Hi\n`
  );
  await writeFile(
    marked,
    `[10/03/2025, 09:05:00] ${ME}: Hello\n[10/03/2025, 09:06:00] +66 80 000 0000: Hi\n[10/03/2025, 09:07:00] ${ME}: Follow up\n`
  );
  copyWhatsappExport(plain, copies);
  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    }).added
  ).toBe(2);
  copyWhatsappExport(marked, copies);
  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    }).added
  ).toBe(1);
});

it("whatsapp-export-group-phone-not-matched: a group whose top sender or name is a phone number is never cut against that person's 1:1 chat", async () => {
  const groupText = [
    "[10/03/2025, 09:05:00] +66 80 000 0000: First",
    "[10/03/2025, 09:06:00] +66 80 000 0000: Second",
    "[10/03/2025, 09:07:00] +66 80 000 0000: Third",
    "[10/03/2025, 09:08:00] Ben: Hey all",
    "[10/03/2025, 09:09:00] Zoe: Hi",
  ].join("\n");
  for (const filename of [
    "_chat.txt",
    "WhatsApp Chat with +66 80 000 0000.txt",
  ]) {
    const dir = tmp("wa-group-phone-");
    const copies = join(dir, "imports", "whatsapp");
    const file = join(dir, filename);
    await writeFile(file, `${groupText}\n`);
    copyWhatsappExport(file, copies);
    const archive = join(dir, "archive");
    const db = openWhatsapp(archive);
    db.run(
      "insert into messages values ('S9', '66800000000@s.whatsapp.net', 'Saved Person', '+66800000000', 'Saved Person', 0, '2025-03-01T09:00:00.000Z', 0, 'ok', '', '2025-03-10T09:07:00.000Z')"
    );
    db.close();
    expect(
      importWhatsappExports(new Set<string>(), {
        archive,
        atWallOf,
        copies,
        windows: false,
        ownerNames,
      })
    ).toMatchObject({ added: 5, left: 0 });
  }
});

it("whatsapp-export-download-suffix: a trailing (N) copy suffix strips only from phone numbers, and +66 80 000 0000 (1) is not imported twice", async () => {
  expect(whatsappExportNameOf("+62 812 3456 789 (1)")).toBe(
    whatsappExportNameOf("+62 812 3456 789")
  );
  expect(whatsappExportNameOf("+62 812 3456 789 (1)")).not.toBe(
    whatsappExportNameOf("+6281234567891")
  );
  expect(whatsappExportNameOf("Ana (2)")).toBe("ana (2)");
  expect(whatsappExportNameOf("Ana (2)")).not.toBe(whatsappExportNameOf("Ana"));

  const dir = tmp("wa-download-copy-");
  const copies = join(dir, "imports", "whatsapp");
  const archive = join(dir, "archive");
  const body = `[10/03/2025, 09:05:00] ${ME}: Hello\n[10/03/2025, 09:06:00] +66 80 000 0000: Hi\n`;
  const first = join(dir, "WhatsApp Chat with +66 80 000 0000.txt");
  const second = join(dir, "WhatsApp Chat with +66 80 000 0000 (1).txt");
  await writeFile(first, body);
  await writeFile(second, `${body}[10/03/2025, 09:07:00] ${ME}: Follow up\n`);
  copyWhatsappExport(first, copies);
  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    })
  ).toMatchObject({ added: 2, left: 0 });
  copyWhatsappExport(second, copies);
  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    })
  ).toMatchObject({ added: 1, left: 0 });
});

it("whatsapp-export-account-id-only: only WhatsApp account ids in parentheses are stripped", async () => {
  expect(whatsappExportNameOf("Ana (ana@shop.example)")).toBe(
    "ana (ana@shop.example)"
  );
  expect(whatsappExportNameOf("Ana (ana@shop.example)")).not.toBe(
    whatsappExportNameOf("Ana")
  );
  expect(whatsappExportNameOf("Ana (66800000000@s.whatsapp.net)")).toBe("ana");
  expect(whatsappExportNameOf("Ana (12345@lid)")).toBe("ana");
  expect(whatsappExportNameOf("Team (120363000@g.us)")).toBe("team");

  const dir = tmp("wa-email-paren-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, "WhatsApp Chat with Ana.txt");
  await writeFile(
    file,
    `[10/03/2025, 09:05:00] ${ME}: Hey\n[10/03/2025, 09:06:00] Ana: Hi\n`
  );
  copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const db = openWhatsapp(archive);
  db.run(
    "insert into messages values ('S9', '66800000001@s.whatsapp.net', 'Ana (ana@shop.example)', '+66800000001', 'Ana', 0, '2025-03-01T09:00:00.000Z', 0, 'ok', '', '2025-03-10T09:07:00.000Z')"
  );
  db.close();
  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    })
  ).toMatchObject({ added: 2, left: 0 });
});

it("whatsapp-export-renamed-chat: a held chat under another name is known by its words, and only its earlier lines come", async () => {
  const dir = tmp("wa-renamed-");
  const copies = join(dir, "imports", "whatsapp");
  const file = join(dir, "chat.txt");
  await writeFile(file, IOS_CHAT);
  copyWhatsappExport(file, copies);
  const archive = join(dir, "archive");
  const db = openWhatsapp(archive);
  db.run(
    "insert into messages values ('S9', '66@s.whatsapp.net', 'Jane (work)', '+6600000001', 'Jane', 0, '2025-03-10T09:06:00.000Z', 0, 'the boiler is broken\nstill dripping', '', '2025-03-10T09:07:00.000Z')"
  );
  db.close();

  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      windows: false,
      ownerNames,
    })
  ).toMatchObject({ added: 1, left: 3 });
});

it("a file of no known shape is a shape report, and no copy of it is kept", async () => {
  const garbage = "hello there\nthis is not a chat\n";
  let shapeError: unknown;
  try {
    read(garbage);
  } catch (error) {
    shapeError = error;
  }
  expect(shapeError).toBeInstanceOf(ShapeReport);
  expect((shapeError as ShapeReport).fields).toStrictEqual({
    counts: { lines: 2 },
    files: [],
    format: "whatsapp-txt",
    keys: [],
  });
  const dir = tmp("wa-garbage-");
  const copies = join(dir, "imports", "whatsapp");
  await mkdir(copies, { recursive: true });
  const hex = digest("sha256", garbage, 12);
  await writeFile(join(copies, `${hex}.txt`), garbage);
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

it("capture-export-drain-bounded: a pass reads at most a slice of copies, and the tried set keeps only copies on disk", async () => {
  const dir = tmp("wa-drain-");
  const copies = join(dir, "imports", "whatsapp");
  await mkdir(copies, { recursive: true });
  const hexes = ["a", "b", "c"].map((n) => n.repeat(12));
  await Promise.all(
    hexes.map((hex) => writeFile(join(copies, `${hex}.txt`), "not a chat\n"))
  );
  const tried = new Set<string>();
  const pass = () =>
    importWhatsappExports(
      tried,
      { archive: join(dir, "archive"), atWallOf, copies, ownerNames },
      2
    ).failed.length;
  expect(pass()).toBe(2);
  expect(pass()).toBe(1);
  expect(pass()).toBe(0);
  await rm(join(copies, `${hexes[0]}.txt`));
  pass();
  expect([...tried].toSorted()).toStrictEqual(hexes.slice(1));
});

it("a .txt or a folder holding its chat text is a WhatsApp export, and nothing else is", async () => {
  const dir = tmp("wa-is-");
  const folder = join(dir, "WhatsApp Chat with Jane Doe");
  await mkdir(folder);
  await writeFile(join(folder, "_chat.txt"), IOS_CHAT);
  expect(isWhatsappExport(folder)).toBe(true);
  expect(isWhatsappExport(join(folder, "_chat.txt"))).toBe(true);
  expect(isWhatsappExport(join(dir, "conversations.json"))).toBe(false);
  expect(isWhatsappExport(join(dir, "nothing-here"))).toBe(false);
  expect(
    readWhatsappExport(folder, { atWall, ownerNames }).messages
  ).toHaveLength(4);
});

it("identical nearby messages in separate chats are never collapsed across exports", async () => {
  const dir = tmp("wa-separate-chats-");
  const copies = join(dir, "imports", "whatsapp");
  const archive = join(dir, "archive");
  const chatA = join(dir, `WhatsApp Chat with ${OTHER}.txt`);
  const chatB = join(dir, "WhatsApp Chat with Bram Cole.txt");
  await writeFile(
    chatA,
    `[10/03/2025, 09:05:00] ${ME}: Ok\n[10/03/2025, 09:05:05] ${OTHER}: Thanks\n`
  );
  await writeFile(
    chatB,
    `[10/03/2025, 09:05:20] ${ME}: Ok\n[10/03/2025, 09:05:25] Bram Cole: Sure\n`
  );
  // Import chat A first, then chat B on a second pass (exercises SQLite-loaded `held` too).
  copyWhatsappExport(chatA, copies);
  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      ownerNames,
    }).added
  ).toBe(2);
  copyWhatsappExport(chatB, copies);
  expect(
    importWhatsappExports(new Set<string>(), {
      archive,
      atWallOf,
      copies,
      ownerNames,
    }).added
  ).toBe(2);
  const oks = readWhatsapp(new Date(0), undefined, {
    archive,
    whatsapp: join(dir, "wa"),
  })
    .filter((m) => m.text === "Ok")
    .map((m) => m.chatName)
    .sort();
  expect(oks).toStrictEqual(["Bram Cole", OTHER]);

  // Also verify same-pass import of two separate unnamed self-chats keeps both identical nearby messages.
  const dir2 = tmp("wa-unnamed-chats-");
  const copies2 = join(dir2, "imports", "whatsapp");
  const archive2 = join(dir2, "archive");
  const solo1 = join(dir2, "solo1.txt");
  const solo2 = join(dir2, "solo2.txt");
  await writeFile(
    solo1,
    `[10/03/2025, 10:00:00] ${ME}: Ok\n[10/03/2025, 10:01:00] ${ME}: note one\n`
  );
  await writeFile(
    solo2,
    `[10/03/2025, 10:00:15] ${ME}: Ok\n[10/03/2025, 10:01:00] ${ME}: note two\n`
  );
  copyWhatsappExport(solo1, copies2);
  copyWhatsappExport(solo2, copies2);
  expect(
    importWhatsappExports(new Set<string>(), {
      archive: archive2,
      atWallOf,
      copies: copies2,
      ownerNames,
    }).added
  ).toBe(4);
  expect(
    readWhatsapp(new Date(0), undefined, {
      archive: archive2,
      whatsapp: join(dir2, "wa"),
    }).filter((m) => m.text === "Ok")
  ).toHaveLength(2);
});

describe("export batch retries", () => {
  it("capture-export-batch-and-retry: bounded commits survive an insertion failure and retry the incomplete copy", async () => {
    const dir = tmp("wa-batched-retry-");
    const file = join(dir, "chat.txt");
    const copies = join(dir, "copies");
    const archive = join(dir, "archive");
    const total = EXPORT_BATCH_MESSAGES * RETRY_MESSAGE_COUNT;
    await writeFile(
      file,
      Array.from(
        { length: total },
        (_, n) =>
          `[13/03/2025, 09:00:00] ${ME}: ${n} ${"x".repeat(LONG_TEXT_BYTES)}`
      ).join("\r\n")
    );
    const copy = copyWhatsappExport(file, copies);
    const tried = new Set<string>();
    const options = { archive, atWallOf, copies, ownerNames };
    const original: typeof withWhatsappArchive = withWhatsappArchive;
    const sizes: number[] = [];
    let commits = 0;
    const archiveStore = await import("../archive/archive-store");
    const wrapped = spyOn(
      archiveStore,
      "withWhatsappArchive"
    ).mockImplementation((archiveDir, use) =>
      original(archiveDir, (db) =>
        use({
          ...db,
          appendExportMessages: (rows) => {
            sizes.push(rows.length);
            expect(rows.length).toBeLessThanOrEqual(EXPORT_BATCH_MESSAGES);
            expect(
              rows.reduce((n, row) => n + Buffer.byteLength(row.text), 0)
            ).toBeLessThanOrEqual(EXPORT_BATCH_BYTES);
            commits += 1;
            if (commits === SECOND_COMMIT) {
              throw new Error("temporary insert failure");
            }
            return db.appendExportMessages(rows);
          },
        })
      )
    );
    try {
      expect(() => importWhatsappExports(tried, options)).toThrow(
        "temporary insert failure"
      );
      expect(tried.has(copy.hex)).toBe(false);
      const db = openWhatsapp(archive);
      expect(
        db.query<{ n: number }, []>("select count(*) as n from messages").get()
          ?.n
      ).toBe(sizes[0]);
      db.close();
      const retry = importWhatsappExports(tried, options);
      expect(retry.added).toBe(total - (sizes[0] ?? 0));
      expect(tried.has(copy.hex)).toBe(true);
      expect(sizes.length).toBeGreaterThan(RETRY_MESSAGE_COUNT);
      expect(importWhatsappExports(new Set(), options).added).toBe(0);
      const done = openWhatsapp(archive);
      expect(
        done
          .query<{ n: number }, []>("select count(*) as n from messages")
          .get()?.n
      ).toBe(total);
      done.close();
    } finally {
      wrapped.mockRestore();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("capture-export-batch-and-retry: a transient file read error leaves the copy retryable", async () => {
    const dir = tmp("wa-read-retry-");
    const copies = join(dir, "copies");
    await mkdir(copies);
    const id = "a".repeat(COPY_ID_LENGTH);
    const path = join(copies, `${id}.txt`);
    await mkdir(path);
    const tried = new Set<string>();
    const options = {
      archive: join(dir, "archive"),
      atWallOf,
      copies,
      ownerNames,
    };
    expect(() => importWhatsappExports(tried, options)).toThrow();
    expect(tried.has(id)).toBe(false);
    await rm(path, { recursive: true });
    await writeFile(path, IOS_CHAT);
    expect(importWhatsappExports(tried, options).added).toBe(
      EXPECTED_CHAT_MESSAGES
    );
    expect(tried.has(id)).toBe(true);
    await rm(dir, { recursive: true, force: true });
  });
});

for (const liveFirst of [true, false]) {
  it(`Windows keeps export gaps and overlap with live rows, live first: ${liveFirst}`, async () => {
    const dir = tmp("wa-windows-");
    try {
      const archive = join(dir, "archive");
      const copies = join(dir, "copies");
      const file = join(dir, "WhatsApp Chat with Team.txt");
      await writeFile(
        file,
        `[10/03/2025, 09:06:00] ${OTHER}: overlap
[10/03/2025, 09:07:00] ${OTHER}: during outage
[10/03/2025, 09:08:00] Guest: still offline
`
      );
      const copy = copyWhatsappExport(file, copies);
      const drain = () =>
        importWhatsappExports(new Set(), {
          archive,
          copies,
          ownerNames,
          atWallOf,
          windows: true,
        });
      const live = () =>
        withWhatsappArchive(archive, (db) =>
          db.appendMessages(
            (
              [
                ["2025-03-10T09:05:00.000Z", "other@g.us", "unrelated"],
                ["2025-03-10T09:06:00.000Z", "team@g.us", "overlap"],
                ["2025-03-10T09:09:00.000Z", "team@g.us", "back online"],
              ] as const
            ).map(([at, chat, text]) => ({
              at,
              chat,
              chatName: "Team",
              fromMe: 0,
              id: at,
              media: "",
              seenAt: at,
              sender: "guest",
              senderName: OTHER,
              shared: 0,
              text,
              type: 0,
            })),
            true
          )
        );
      const queuedLive = liveFirst ? live() : 0;
      expect(queuedLive).toBe(liveFirst ? 3 : 0);
      expect(drain().added).toBe(3);
      expect(live()).toBe(liveFirst ? 0 : 3);
      expect(live()).toBe(0);
      // A shared display name and nearby words cannot identify a group or a message.
      await writeFile(
        file,
        `[10/03/2025, 09:06:01] ${OTHER}: overlap
[10/03/2025, 09:06:02] ${ME}: my reply
`
      );
      copyWhatsappExport(file, copies);
      expect(drain().added).toBe(2);
      expect(drain().added).toBe(0);
      const rows = readWhatsapp(new Date(0), undefined, {
        archive,
        whatsapp: join(dir, "wa"),
      });
      expect(rows).toHaveLength(8);
      expect(rows.find((m) => m.text === "my reply")?.fromMe).toBe(true);
      expect(
        rows
          .filter((m) => m.chat === `export:${copy.hex}`)
          .map((m) => [m.text, m.fromMe])
      ).toEqual([
        ["overlap", false],
        ["during outage", false],
        ["still offline", false],
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

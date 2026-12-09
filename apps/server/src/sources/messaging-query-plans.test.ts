import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ANA,
  lineHomeserver,
  ME,
  ROOM,
} from "../test-data/matrix-homeserver-fixture";
import { readArchivedMessageAt } from "./archived";
import { copyBridged } from "./bridged";
import { bridgedMessaging } from "./bridged-chats";
import { networkNamed } from "./networks";
import { openWhatsapp } from "./whatsapp";
import { whatsappMessaging } from "./whatsapp-chats";

// Every query Messaging's readers send to the archive's message tables uses an index: a chat's page, its list row and
// what changed must stay a seek at ten years of messages, never a scan. Each reader runs on a small made-up store while
// every statement it prepares is explained; a SCAN of a message table (by name or alias) with no index fails.

const TABLES = ["messages", "reactions", "stickers", "message_details"];
const SCAN = /^SCAN (\w+)/;
const BY_INDEX = /USING (?:COVERING )?INDEX/;
const NOT_ALIASES = new Set(
  "where on join group order limit left inner cross union using set and select".split(
    " "
  )
);
const proto = Database.prototype as unknown as Record<
  "prepare" | "query",
  (this: Database, sql: string, ...rest: unknown[]) => unknown
>;
const original = { prepare: proto.prepare, query: proto.query };

/** Every statement `run` prepares on a message table, with its plan. */
function explainedOf(run: () => void) {
  const explained: { plan: string[]; sql: string }[] = [];
  for (const method of ["prepare", "query"] as const) {
    proto[method] = function (this: Database, sql, ...rest) {
      if (TABLES.some((t) => new RegExp(`\\b${t}\\b`).test(sql))) {
        const rows = (
          original.query.call(this, `explain query plan ${sql}`) as {
            all: () => { detail: string }[];
          }
        ).all();
        explained.push({ plan: rows.map((r) => r.detail), sql });
      }
      return original[method].call(this, sql, ...rest);
    };
  }
  try {
    run();
  } finally {
    Object.assign(proto, original);
  }
  return explained;
}

/**
 * A plan's scans of a message table (by name or by an alias no CTE shares) with no index to read it by. A whole covering
 * index read passes: the chat list's `group by chat` reads every (chat, at) pair, never a row.
 */
function unindexedScansOf({ plan, sql }: { plan: string[]; sql: string }) {
  const aliasesOf = (tables: string) =>
    [
      ...sql.matchAll(
        new RegExp(
          `\\b(?:from|join)\\s+(${tables})\\s+(?:as\\s+)?([a-z_]\\w*)`,
          "gi"
        )
      ),
    ]
      .map(([, , alias]) => alias as string)
      .filter((alias) => !NOT_ALIASES.has(alias.toLowerCase()));
  const ofOthers = new Set(aliasesOf(`(?!${TABLES.join("|")}\\b)\\w+`));
  const names = new Set([
    ...TABLES,
    ...aliasesOf(TABLES.join("|")).filter((a) => !ofOthers.has(a)),
  ]);
  return plan.filter((line) => {
    const scanned = SCAN.exec(line)?.[1];
    return scanned && names.has(scanned) && !BY_INDEX.test(line);
  });
}

function expectIndexed(run: () => void) {
  const explained = explainedOf(run);
  expect(explained.length).toBeGreaterThan(0);
  expect(
    explained.flatMap((e) =>
      unindexedScansOf(e).map(
        (line) =>
          `${line}\n  of ${e.plan.join(" / ")}\n  in ${e.sql.trim().slice(0, 200)}`
      )
    )
  ).toEqual([]);
}

test("bridged reads: the list, a page each way, a message's versions, read through, changed and a message's instant seek by index", () => {
  const hs = lineHomeserver();
  const archive = mkdtempSync(join(tmpdir(), "plans-archive-"));
  const text = (body: string, sender = ANA) =>
    hs.event("m.room.message", sender, { body, msgtype: "m.text" });
  const hi = text("hi");
  hs.event("m.reaction", ME, {
    "m.relates_to": { event_id: hi, key: "👍", rel_type: "m.annotation" },
  });
  hs.event("m.room.message", ANA, {
    body: "* hey",
    "m.new_content": { body: "hey", msgtype: "m.text" },
    "m.relates_to": { event_id: hi, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  hs.event("m.sticker", ANA, {
    body: "😺",
    info: { mimetype: "image/webp" },
    url: "mxc://life.local/s",
  });
  text("you there?", ME);
  copyBridged("line", archive, Date.now(), hs.synapse);
  const reads = bridgedMessaging(networkNamed("line"), {
    archive,
    synapse: hs.synapse,
  });
  expectIndexed(() => {
    const [newest] = reads.page(ROOM, {}, 2);
    const cursor = { at: newest?.at as string, id: newest?.id as string };
    reads.page(ROOM, { before: cursor }, 2);
    reads.page(ROOM, { after: cursor }, 2);
    reads.page(ROOM, { around: cursor.id }, 2);
    reads.chatList(new Date(0));
    reads.versions(ROOM, cursor.id);
    reads.readThrough([ROOM]);
    reads.changed({});
    expect(readArchivedMessageAt("line", cursor.id, archive)).toBeDefined();
  });
});

test("WhatsApp reads: the list, a page each way, versions, changed and a message's instant seek by index", () => {
  const dir = mkdtempSync(join(tmpdir(), "plans-wa-"));
  const archive = join(dir, "archive");
  const whatsapp = join(dir, "app");
  mkdirSync(whatsapp, { recursive: true });
  const db = openWhatsapp(archive);
  const chat = "33600000001@s.whatsapp.net";
  for (const [stanza, minutes, type] of [
    ["S1", 1, 0],
    ["S2", 2, 1],
    ["S3", 3, 0],
  ] as const) {
    const instant = new Date(Date.UTC(2026, 11, 1, 10, minutes)).toISOString();
    db.run(
      `insert into messages (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
       values (?, ?, 'Ben', ?, '', 0, ?, ?, ?, '', ?)`,
      [stanza, chat, chat, instant, type, `m${minutes}`, instant]
    );
  }
  const reads = whatsappMessaging({
    archive,
    bridges: join(dir, "bridges"),
    now: () => Date.now(),
    whatsapp,
  });
  expectIndexed(() => {
    const [newest] = reads.page(chat, {}, 2);
    const cursor = { at: newest?.at as string, id: newest?.id as string };
    reads.page(chat, { before: cursor }, 2);
    reads.page(chat, { after: cursor }, 2);
    reads.page(chat, { around: cursor.id }, 2);
    reads.chatList(new Date(0));
    reads.versions(chat, cursor.id);
    reads.changed({});
    expect(readArchivedMessageAt("whatsapp", cursor.id, archive)).toBeDefined();
  });
});

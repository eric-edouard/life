import type { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { basename, extname, join } from "node:path";
import { clock } from "../core/clock";
import { writeWhole } from "../core/files";
import { digest } from "../core/hash";
import { OWNER_DATA_DIR } from "../core/paths";
import { ShapeReport, shapeOf } from "../core/shape-report";
import { openReadOnly } from "../core/sqlite";
import { appendWhatsappExportMessages, openWhatsapp } from "./archive-store";
import { ARCHIVE, archiveDb } from "./archived";
import {
  type ExportContext,
  type ExportDoor,
  stripDirectionMarks,
} from "./contract";
import { isInstagramExport, SAME_WITHIN } from "./instagram-export";

// WhatsApp's own export of a chat ("Export chat", from the phone): a `.txt` of lines, without or with media. A line
// is a message (`[DD/MM/YYYY, HH:MM:SS] Name: text` on an iPhone, `DD/MM/YYYY, HH:MM - Name: text` on Android, a 12h
// clock too), a system line (no name), or a continuation of the message above. Its wall times are in the phone's zone
// when it exported, read as Life's zone when the copy was made. The copy is kept as it came in `imports/whatsapp/`, and its messages land in the WhatsApp archive as export
// rows (`docs/glossary.md`), like Instagram's: the archiver reads them as messages, never as arrivals.

/**
 * The instant a wall clock in one zone reaches (`wallClockAt`, passed in: sources read no memory). An export's lines keep
 * that historical conversion, in the zone Life had when the copy was made, so their rows keep their ids.
 */
export type AtWall = ExportContext["atWall"];

/** One message of an export, as the archive's row says it. */
export interface ExportedMessage {
  at: string;
  fromMe: boolean;
  sender: string;
  senderName: string;
  text: string;
}

/** An export's chat: its messages oldest first, and the other person's name when the file or its senders say it. */
export interface WhatsappExport {
  chatName: string | null;
  messages: ExportedMessage[];
  /** The name the export gives him, or (no name of his in it) the commonest sender's. */
  owner: string | null;
}

/** Where a WhatsApp export's copies are kept: `imports/whatsapp/`, beside the assistants' copies. */
const whatsappCopiesDir = (data = OWNER_DATA_DIR) =>
  join(data, "imports", "whatsapp");

/** Copies read in one archive pass; the rest wait for the next (`importWhatsappExports`). */
export const EXPORT_SLICE = 8;

/** A copy's file name: the first 12 hex of its sha256 (the same bytes are kept once), then the chat's name if known. */
const COPY = /^([0-9a-f]{12})(?: (.+))?\.txt$/;

/** A copy's file name as `copyWhatsappExport` writes it: its hex and the chat's name, or none for another file. */
const whatsappCopyOf = (file: string) => {
  const [, id, name] = COPY.exec(file) ?? [];
  return id ? { id, name } : undefined;
};
/** A chat's text as the phone zips it, or as it exports a chat (its name is not a word of any line). */
const CHAT_FILE = /^(?:_chat|WhatsApp Chat with .+)\.txt$/i;
/** The chat's name in an export's file name, or in the folder an iPhone's zip unzips to. */
const NAMED_CHAT = /^WhatsApp Chat (?:with|-) (.+?)(?:\.txt|\.zip)?$/i;

/** Whether `path` is a WhatsApp chat export: a `.txt`, or a folder holding `_chat.txt` or `WhatsApp Chat with …`. */
export function isWhatsappExport(path: string) {
  if (!existsSync(path)) {
    return false;
  }
  if (!statSync(path).isDirectory()) {
    return extname(path).toLowerCase() === ".txt";
  }
  return readdirSync(path).some((f) => CHAT_FILE.test(f));
}

/** Whether its own name says it is WhatsApp's chat text: one Life can't read yet is then kept for an update. */
export const isNamedWhatsappExport = (path: string) =>
  CHAT_FILE.test(basename(chatFileOf(path)));

/** The export's text file: `path` itself, or the chat text a folder holds (`_chat.txt` first). */
function chatFileOf(path: string) {
  if (!statSync(path).isDirectory()) {
    return path;
  }
  const names = readdirSync(path)
    .filter((f) => CHAT_FILE.test(f))
    .sort();
  const name = names.includes("_chat.txt") ? "_chat.txt" : names[0];
  if (!name) {
    throw new Error(`${path} holds no WhatsApp chat text`);
  }
  return join(path, name);
}

/** The chat's name as the file's (or the folder's) own name says it: `WhatsApp Chat with Jane Doe.txt`, `WhatsApp Chat - Jane Doe`; none for `_chat.txt`. */
export const exportChatNameOf = (path: string) =>
  NAMED_CHAT.exec(basename(path))?.[1]?.trim();

/** The lines as WhatsApp writes them: without its invisible marks, its BOM and its narrow no-break spaces. */
const BOM = /\ufeff/g;
const NARROW = /[\u202f\u00a0]/g;
const LINES = /\r?\n/;
const linesOf = (text: string) =>
  stripDirectionMarks(text)
    .replaceAll(BOM, "")
    .replaceAll(NARROW, " ")
    .split(LINES);

const CLOCK = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?`;
/** An iPhone's line: `[10/03/2025, 09:05:03] Name: text`, its clock 12h or 24h. */
const IOS = new RegExp(
  String.raw`^\[(\d{1,2})([./])(\d{1,2})\2(\d{2,4}),\s*${CLOCK}\]\s?(.*)$`
);
/** Android's: `10/03/2025, 09:05 - Name: text`. */
const ANDROID = new RegExp(
  String.raw`^(\d{1,2})([./])(\d{1,2})\2(\d{2,4}),\s*${CLOCK}\s*[-–]\s?(.*)$`
);
/** An afternoon in a 12h clock. */
const PM = /p/i;
/** The rest of a line: the sender, then the words. A system line has no `Name: ` and is skipped. */
const SPOKEN = /^([^:\n]{1,120}): ?([\s\S]*)$/;

/** A line's stamp as both phones write it, with the rest of the line after it. */
function stampedOf(line: string) {
  const match = IOS.exec(line) ?? ANDROID.exec(line);
  if (!match) {
    return;
  }
  const [, a, , b, year, hh, mm, ss, ampm, rest] = match;
  return {
    a: Number(a),
    ampm,
    b: Number(b),
    hh: Number(hh),
    mm: Number(mm),
    rest: rest ?? "",
    ss: Number(ss ?? 0),
    year: Number(year),
  };
}

const two = (n: number) => `${n}`.padStart(2, "0");
const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A chat export as read: its messages, whose side each is on (`ownerNames`, his names in truth/), and the name the
 * export gives him. The day/month order comes from the data (a field over 12 says which it is; else day first), and
 * each line's wall time becomes an instant through `atWall`. What cannot be a line of any format is a `ShapeReport`.
 */
export function parseWhatsappExport(
  text: string,
  o: { atWall: AtWall; name?: string; ownerNames: string[] }
): WhatsappExport {
  const lines = linesOf(text);
  // WhatsApp ends its file with a line break: the empty line after the last message is no part of it.
  if (lines.at(-1) === "") {
    lines.pop();
  }
  const stamped: NonNullable<ReturnType<typeof stampedOf>>[] = [];
  for (const line of lines) {
    const stamp = stampedOf(line);
    if (stamp) {
      stamped.push(stamp);
      continue;
    }
    const last = stamped.at(-1);
    if (!last) {
      if (line.trim()) {
        throw shapeOf("whatsapp-txt", { counts: { lines: lines.length } });
      }
      continue;
    }
    // A line with no stamp continues the message above it (its own blank lines too).
    last.rest += `\n${line}`;
  }
  if (stamped.length === 0) {
    throw shapeOf("whatsapp-txt", { counts: { lines: lines.length } });
  }
  const dayFirst =
    stamped.some((s) => s.a > 12) || !stamped.some((s) => s.b > 12);
  const at = (s: (typeof stamped)[number]) => {
    const [day, month] = dayFirst ? [s.a, s.b] : [s.b, s.a];
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      return;
    }
    const hour = s.ampm ? (s.hh % 12) + (PM.test(s.ampm) ? 12 : 0) : s.hh;
    const year = s.year < 100 ? (s.year < 70 ? 2000 : 1900) + s.year : s.year;
    // The seconds the export writes too: two messages of one minute keep their order.
    const start = Date.parse(
      o.atWall(`${year}-${two(month)}-${two(day)}`, `${two(hour)}:${two(s.mm)}`)
    );
    return new Date(start + s.ss * 1000).toISOString();
  };
  const said = stamped.flatMap((s) => {
    const when = at(s);
    const spoken = SPOKEN.exec(s.rest);
    return when && spoken
      ? [
          {
            at: when,
            name: (spoken[1] as string).trim(),
            text: spoken[2] ?? "",
          },
        ]
      : [];
  });
  const count = new Map<string, number>();
  for (const s of said) {
    count.set(s.name, (count.get(s.name) ?? 0) + 1);
  }
  const senders = [...count].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  // ponytail: with no name of his in the export (another phone's, or truth renamed since), the commonest sender is
  // read as him, and a chat whose file gave no name takes its commonest other member's; a system line of a locale that
  // puts a colon in it reads as a message. Each shows in the chat and a correction keeps the row.
  const owner =
    senders.find((s) => o.ownerNames.some((name) => sameName(name, s))) ??
    senders[0] ??
    null;
  const others = senders.filter((s) => s !== owner);
  return {
    chatName: o.name ?? others[0] ?? null,
    messages: said.map((s) => ({
      at: s.at,
      fromMe: s.name === owner,
      sender: s.name === owner ? "me" : s.name,
      senderName: s.name,
      text: s.text,
    })),
    owner,
  };
}

/** An export read from its file (or from the folder holding its chat text), its chat's name as the file gives it. */
export const readWhatsappExport = (
  path: string,
  o: { atWall: AtWall; ownerNames: string[] }
) =>
  parseWhatsappExport(readFileSync(chatFileOf(path), "utf8"), {
    ...o,
    name: exportChatNameOf(path),
  });

/**
 * An export kept as it came at `imports/whatsapp/<12 hex of its sha256> <chat's name>.txt` (the name only the file or
 * folder gave, so the copy keeps it): never rewritten, the same bytes being one copy.
 */
export function copyWhatsappExport(from: string, copies = whatsappCopiesDir()) {
  const text = chatFileOf(from);
  const bytes = readFileSync(text);
  const hex = digest("sha256", bytes, 12);
  const name = exportChatNameOf(text) ?? exportChatNameOf(from);
  const path = join(copies, `${hex}${name ? ` ${name}` : ""}.txt`);
  const isNew = !(
    existsSync(copies) &&
    readdirSync(copies).some((f) => whatsappCopyOf(f)?.id === hex)
  );
  if (isNew) {
    mkdirSync(copies, { recursive: true });
    writeWhole(path, bytes);
  }
  return { hex, isNew, path };
}

/** An export as `import` reads it, or the shape Life can't read. */
function readOrShapeOf(path: string, ctx: ExportContext) {
  try {
    return readWhatsappExport(path, ctx);
  } catch (error) {
    if (error instanceof ShapeReport) {
      return error;
    }
    throw error;
  }
}

/** Whether the archive holds export rows for a copy: one with none is a copy the import has not read. */
const hasExportRows = (db: Database | undefined, id: string): boolean => {
  if (!db) {
    return false;
  }
  try {
    return Boolean(
      db.query("select 1 from messages where chat = ?").get(`export:${id}`)
    );
  } catch {
    // A store being written or not yet shaped: read the copy as one without rows.
    return false;
  }
};

/** The copies with no export rows in the archive (read-only) whose parse throws a shape report, each with when it was copied. */
function pausedCopies(data?: string, archive = ARCHIVE) {
  const dir = whatsappCopiesDir(data);
  if (!existsSync(dir)) {
    return [];
  }
  const path = archiveDb("whatsapp", archive);
  const db = existsSync(path) ? openReadOnly(path) : undefined;
  try {
    return readdirSync(dir).flatMap((file) => {
      const copy = whatsappCopyOf(file);
      if (!(copy && !hasExportRows(db, copy.id))) {
        return [];
      }
      const at = join(dir, file);
      try {
        // The owner names and zone are not needed to fail on a shape.
        parseWhatsappExport(readFileSync(at, "utf8"), {
          atWall: (day, hm) => `${day}T${hm}:00.000Z`,
          ownerNames: [],
        });
        return [];
      } catch (error) {
        return error instanceof ShapeReport
          ? [{ at: statSync(at).mtime.toISOString(), report: error }]
          : [];
      }
    });
  } catch {
    // A folder this read cannot list (a permission, a race): no copy is reported as paused.
    return [];
  } finally {
    db?.close();
  }
}

const WRONG_FILE =
  "That is no WhatsApp chat export: in WhatsApp choose Export chat, then import its .txt (or the folder holding it). Nothing was kept.";

/**
 * WhatsApp's chat export through `import`: a `.txt`, or the folder holding it (not an Instagram export's, which holds
 * `.txt` files too). Kept as it came in `imports/whatsapp/`; the archiver reads it on its next pass. One named as
 * WhatsApp's that Life can't read yet is kept too (an update reads it); any other unreadable file is the wrong one.
 */
export const whatsappExportDoor: ExportDoor = {
  dry(path, ctx) {
    const parsed = readOrShapeOf(path, ctx);
    return parsed instanceof ShapeReport
      ? { counts: { ...parsed.fields }, isUnreadable: true }
      : {
          counts: {
            chat: parsed.chatName,
            from: parsed.messages[0]?.at,
            messages: parsed.messages.length,
            to: parsed.messages.at(-1)?.at,
          },
        };
  },
  isExport: (path) => isWhatsappExport(path) && !isInstagramExport(path),
  keep(path, ctx) {
    const parsed = readOrShapeOf(path, ctx);
    const isUnknown = parsed instanceof ShapeReport;
    if (isUnknown && !isNamedWhatsappExport(path)) {
      return { isRefused: true, message: WRONG_FILE };
    }
    const kept = copyWhatsappExport(path).isNew ? "kept" : "kept already";
    return {
      message: isUnknown
        ? `WhatsApp: Life can't read this export's format yet; it is ${kept} and read by itself after an update.`
        : `WhatsApp: ${parsed.messages.length} messages ${kept}; the archiver reads them on its next pass.`,
    };
  },
  paused: (dirs) => pausedCopies(dirs.data, dirs.archive),
};

/**
 * What a pass over the copies did: the messages it added, and the copies whose shape Life does not know (skipped, and
 * read again only by a new process, an update, with nothing stored).
 */
export interface WhatsappImport {
  added: number;
  failed: ShapeReport[];
}

/** A chat's dedupe key across re-exports: its normalized chat name when known, else its own export chat id. */
const chatKeyOf = (chatName: string | null, chat: string) => {
  const named = chatName?.trim().toLowerCase();
  return named ? `name:${named}` : `chat:${chat}`;
};

/** A message as two exports of one chat both say it: its chat, its side, its sender and its words. */
const sayingOf = (m: {
  chat: string;
  chatName: string | null;
  fromMe: boolean | number;
  senderName: string;
  text: string;
}) =>
  `${chatKeyOf(m.chatName, m.chat)}\u0000${m.fromMe ? 1 : 0}\u0000${m.senderName}\u0000${m.text}`;

/**
 * Reads each copy in `imports/whatsapp/` not in `tried` and with no rows in the WhatsApp archive yet, and writes its
 * messages as export rows (`export:<hex>/<ms>/<n>`, chat `export:<hex>`): only those before the archive's earliest
 * copied message (`ponytail:` one cut for the whole archive, no per-message match; no copied message yet, all of them),
 * and none another export already holds (the same side, sender and words within `SAME_WITHIN`: a later export of the
 * same chat adds only what is new). Each copy's wall times are read in the zone of when it was copied (`atWallOf`).
 * Insert only, one transaction. `tried` takes each copy either way, so a failure waits for a new process (an update);
 * it keeps only copies still on disk, so it never outgrows the folder. At most `slice` copies a pass: the rest the next.
 */
export function importWhatsappExports(
  tried: Set<string>,
  o: {
    archive?: string;
    atWallOf: (copiedAt: string) => AtWall;
    copies?: string;
    ownerNames: string[];
  },
  slice = EXPORT_SLICE
): WhatsappImport {
  const copies = o.copies ?? whatsappCopiesDir();
  if (!existsSync(copies)) {
    tried.clear();
    return { added: 0, failed: [] };
  }
  const onDisk = readdirSync(copies).flatMap((f) => {
    const copy = whatsappCopyOf(f);
    return copy ? [{ ...copy, path: join(copies, f) }] : [];
  });
  const ids = new Set(onDisk.map((c) => c.id));
  for (const id of tried) {
    if (!ids.has(id)) {
      tried.delete(id);
    }
  }
  const fresh = onDisk
    .filter((c) => !tried.has(c.id))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, slice);
  if (fresh.length === 0) {
    return { added: 0, failed: [] };
  }
  const seenAt = clock().toISOString();
  const db = openWhatsapp(o.archive ?? ARCHIVE);
  const failed: ShapeReport[] = [];
  const rows: (string | number | null)[][] = [];
  try {
    const cut =
      db
        .query<{ at: string | null }, []>(
          "select min(at) as at from messages where id not like 'export:%'"
        )
        .get()?.at ?? undefined;
    // What the exports already hold, by saying: the instants each was said at.
    const held = new Map<string, number[]>();
    const hold = (saying: string, ms: number) =>
      held.set(saying, [...(held.get(saying) ?? []), ms]);
    for (const h of db
      .query<
        {
          at: string;
          chat: string;
          chatName: string | null;
          fromMe: number;
          senderName: string;
          text: string;
        },
        []
      >(
        "select at, chat, chatName, fromMe, senderName, text from messages where id like 'export:%'"
      )
      .all()) {
      hold(sayingOf(h), Date.parse(h.at));
    }
    for (const copy of fresh) {
      tried.add(copy.id);
      const chat = `export:${copy.id}`;
      const have = db
        .query("select 1 from messages where chat = ? limit 1")
        .get(chat);
      if (have) {
        continue;
      }
      let read: WhatsappExport;
      try {
        read = parseWhatsappExport(readFileSync(copy.path, "utf8"), {
          atWall: o.atWallOf(statSync(copy.path).mtime.toISOString()),
          name: copy.name,
          ownerNames: o.ownerNames,
        });
      } catch (error) {
        if (!(error instanceof ShapeReport)) {
          throw error;
        }
        failed.push(error);
        continue;
      }
      read.messages.forEach((m, n) => {
        const ms = Date.parse(m.at);
        const saying = sayingOf({ ...m, chat, chatName: read.chatName });
        if (
          (cut && m.at >= cut) ||
          held.get(saying)?.some((at) => Math.abs(at - ms) <= SAME_WITHIN)
        ) {
          return;
        }
        rows.push([
          `export:${copy.id}/${ms}/${n + 1}`,
          chat,
          read.chatName,
          m.sender,
          m.senderName,
          m.fromMe ? 1 : 0,
          m.at,
          0,
          m.text,
          "",
          seenAt,
        ]);
      });
      // Held for the copies after it, never for itself: a chat may say "ok" twice in a minute.
      for (const m of read.messages) {
        hold(
          sayingOf({ ...m, chat, chatName: read.chatName }),
          Date.parse(m.at)
        );
      }
    }
    return { added: appendWhatsappExportMessages(db, rows), failed };
  } finally {
    db.close();
  }
}

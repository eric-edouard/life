import type { Database } from "bun:sqlite";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

import { clock, MIN } from "../../core/clock";
import { readBytes, readLinesAt } from "../../core/file-lines";
import { WINDOWS } from "../../core/platform";
import { ShapeReport, shapeOf } from "../../core/shape-report";
import { openReadOnly } from "../../core/sqlite";
import type {
  WhatsappArchive,
  WhatsappExportMessage,
} from "../archive/archive-store";
import { withWhatsappArchive } from "../archive/archive-store";
import {
  ARCHIVE,
  archiveDb,
  isPhoneNumber,
  whatsappExportNameOf,
} from "../archive/archived";
import { isInstagramExport, SAME_WITHIN } from "../instagram/instagram-export";
import type { ExportContext, ExportDoor } from "../shared/contract";
import { stripDirectionMarks } from "../shared/normalize";
import { copyWhatsappExport } from "./whatsapp-export-copy";
import {
  chatFileOf,
  exportChatNameOf,
  isNamedWhatsappExport,
  isWhatsappExport,
  whatsappCopiesDir,
  whatsappCopyOf,
} from "./whatsapp-export-files";
import { whatsappJidOf } from "./whatsapp-lids";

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
  /** The name the export gives him, or the commonest sender on Mac only. */
  owner: string | null;
}

/** Copies read in one archive pass; the rest wait for the next (`importWhatsappExports`). */
export const EXPORT_SLICE = 8;

/** The lines as WhatsApp writes them: without its invisible marks, its BOM and its narrow no-break spaces. */
const BOM = /\uFEFF/gu;
const NARROW = /[\u202F\u00A0]/g;
const LINES = /\r?\n/;
const linesOf = (text: string): string[] =>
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

const two = (n: number): string => `${n}`.padStart(2, "0");
const sameName = (a: string, b: string): boolean =>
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
  const messages: ExportedMessage[] = [];
  const header = scanExport(
    (line) => {
      const lines = linesOf(text);
      if (lines.at(-1) === "") {
        lines.pop();
      }
      for (const value of lines) {
        line(value);
      }
    },
    o,
    (m) => {
      messages.push(m);
    }
  );
  return { ...header, messages };
}

type ScanLines = (line: (text: string) => void) => void;
interface ExportOptions {
  windows?: boolean;
  atWall: AtWall;
  name?: string;
  ownerNames: string[];
}

/** One pending message at a time, including its continuation lines. */
const scanStamps = (
  scan: ScanLines,
  visit: (s: NonNullable<ReturnType<typeof stampedOf>>) => void
): void => {
  let pending: ReturnType<typeof stampedOf>;
  let count = 0;
  let isInvalid = false;
  scan((raw) => {
    count += 1;
    const line = stripDirectionMarks(raw)
      .replaceAll(BOM, "")
      .replaceAll(NARROW, " ");
    const stamp = stampedOf(line);
    if (stamp) {
      if (pending) {
        visit(pending);
      }
      pending = stamp;
    } else if (pending) {
      pending.rest += `\n${line}`;
    } else if (line.trim()) {
      isInvalid = true;
    }
  });
  if (!pending || isInvalid) {
    throw shapeOf("whatsapp-txt", { counts: { lines: count } });
  }
  visit(pending);
};

/** Metadata passes preserve whole-export date/owner inference; the final pass emits rows without retaining them. */
const scanExport = (
  scan: ScanLines,
  o: ExportOptions,
  visit: (m: ExportedMessage, chatName: string | null, n: number) => void
): Omit<WhatsappExport, "messages"> => {
  let hasDay = false;
  let hasMonth = false;
  scanStamps(scan, (s) => {
    hasDay ||= s.a > 12;
    hasMonth ||= s.b > 12;
  });
  const dayFirst = hasDay || !hasMonth;
  const at = (s: NonNullable<ReturnType<typeof stampedOf>>) => {
    const [day, month] = dayFirst ? [s.a, s.b] : [s.b, s.a];
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      return;
    }
    const hour =
      s.ampm !== undefined && s.ampm !== ""
        ? (s.hh % 12) + (PM.test(s.ampm) ? 12 : 0)
        : s.hh;
    const year = s.year < 100 ? (s.year < 70 ? 2000 : 1900) + s.year : s.year;
    const start = Date.parse(
      o.atWall(`${year}-${two(month)}-${two(day)}`, `${two(hour)}:${two(s.mm)}`)
    );
    return new Date(start + s.ss * 1000).toISOString();
  };
  const count = new Map<string, number>();
  scanStamps(scan, (s) => {
    const spoken = SPOKEN.exec(s.rest);
    if (at(s) !== undefined && spoken !== null) {
      const name = (spoken[1] as string).trim();
      count.set(name, (count.get(name) ?? 0) + 1);
    }
  });
  const senders = [...count].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const owner =
    senders.find((s) => o.ownerNames.some((name) => sameName(name, s))) ??
    ((o.windows ?? WINDOWS) ? undefined : senders[0]) ??
    null;
  const chatName = o.name ?? senders.find((s) => s !== owner) ?? null;
  let n = 0;
  scanStamps(scan, (s) => {
    const when = at(s);
    const spoken = SPOKEN.exec(s.rest);
    if (when === undefined || spoken === null) {
      return;
    }
    const name = (spoken[1] as string).trim();
    visit(
      {
        at: when,
        fromMe: name === owner,
        sender: name === owner ? "me" : name,
        senderName: name,
        text: spoken[2] ?? "",
      },
      chatName,
      n
    );
    n += 1;
  });
  return { chatName, owner };
};

/** Immutable export files may have an unended final line; readLinesAt bounds the rest in byte chunks. */
const CR = /\r$/u;
const scanFile =
  (path: string): ScanLines =>
  (visit) => {
    const fd = openSync(path, "r");
    try {
      const { size } = statSync(path);
      const end = readLinesAt(fd, 0, size, (_, bytes) =>
        visit(bytes.toString("utf8").replace(CR, ""))
      );
      if (end < size) {
        visit(readBytes(fd, end, size).toString("utf8").replace(CR, ""));
      }
    } finally {
      closeSync(fd);
    }
  };

/** An export read from its file (or from the folder holding its chat text), its chat's name as the file gives it. */
export const readWhatsappExport = (
  path: string,
  o: { atWall: AtWall; ownerNames: string[] }
) =>
  parseWhatsappExport(readFileSync(chatFileOf(path), "utf-8"), {
    ...o,
    name: exportChatNameOf(path),
  });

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
        parseWhatsappExport(readFileSync(at, "utf-8"), {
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
export const whatsappExportDoor = {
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
  keep(path, ctx, { requireMessages = false } = {}) {
    const parsed = readOrShapeOf(path, ctx);
    const isUnknown = parsed instanceof ShapeReport;
    if (
      requireMessages
        ? isUnknown || !parsed.messages.length
        : isUnknown && !isNamedWhatsappExport(path)
    ) {
      return { isRefused: true, message: WRONG_FILE };
    }
    const kept = copyWhatsappExport(path).isNew ? "kept" : "kept already";
    return {
      counts: { messages: isUnknown ? 0 : parsed.messages.length },
      message: isUnknown
        ? `WhatsApp: Life can't read this export's format yet; it is ${kept} and read by itself after an update.`
        : `WhatsApp: ${parsed.messages.length} messages ${kept}; the archiver reads them on its next pass.`,
    };
  },
  paused: (dirs) => pausedCopies(dirs.data, dirs.archive),
} satisfies ExportDoor;

/**
 * What a pass over the copies did: the messages it added, and the copies whose shape Life does not know (skipped, and
 * read again only by a new process, an update, with nothing stored).
 */
export interface WhatsappImport {
  added: number;
  failed: ShapeReport[];
  /** Lines left out: from when Life's own copy of that chat begins. */
  left: number;
}

/** A committed batch holds at most this many messages or text bytes (one larger message stays intact). */
export const EXPORT_BATCH_MESSAGES = 256;
export const EXPORT_BATCH_BYTES = 1_048_576;

/** Words long enough that the same ones, from the same side at the same minute, are the same chat. */
const TELLING_CHARS = 16;

/**
 * From when the archive's own copy covers this export's chat: the earliest copied message of every copied chat of its
 * name (a bridge's tag on it aside) or holding one of its telling lines. None for a chat the archive doesn't hold, imported whole.
 */
const cutOf = (
  db: WhatsappArchive,
  path: string,
  o: ExportOptions
): number | undefined => {
  const chats = db.nativeChats();
  const held = new Set<string | null>();
  const others = new Set<string>();
  let name: string | undefined;
  let phoneKey: string | undefined;
  scanExport(scanFile(path), o, (m, chatName) => {
    if (!m.fromMe) {
      others.add(m.senderName);
    }
    if (name === undefined && chatName !== null) {
      const normalized = whatsappExportNameOf(chatName);
      if (normalized !== null) {
        name = normalized;
        if (isPhoneNumber(normalized)) {
          phoneKey = whatsappJidOf(normalized);
        }
      }
    }
    if (m.text.length >= TELLING_CHARS) {
      for (const chat of db.nativeChatsSaying(
        { at: m.at, fromMe: m.fromMe ? 1 : 0, text: m.text },
        // An Android export gives no seconds.
        MIN
      )) {
        held.add(chat);
      }
    }
  });
  // A phone number names one person, never a group.
  if (phoneKey !== undefined && others.size > 1) {
    phoneKey = undefined;
    name = undefined;
  }
  for (const c of chats) {
    if (
      (phoneKey !== undefined && c.chat === phoneKey) ||
      (name !== undefined && whatsappExportNameOf(c.chatName) === name)
    ) {
      held.add(c.chat);
    }
  }
  const firsts = chats
    .filter((c) => held.has(c.chat))
    .map((c) => Date.parse(c.first));
  return firsts.length > 0
    ? firsts.reduce((a, b) => Math.min(a, b))
    : undefined;
};

const appendExportCopy = (
  db: WhatsappArchive,
  copy: { id: string; path: string },
  o: ExportOptions & { seenAt: string }
): { added: number; left: number } => {
  const chat = `export:${copy.id}`;
  let rows: WhatsappExportMessage[] = [];
  let bytes = 0;
  let added = 0;
  let left = 0;
  const cut = o.windows === true ? undefined : cutOf(db, copy.path, o);
  const flush = (): void => {
    if (rows.length === 0) {
      return;
    }
    added += db.appendExportMessages(rows);
    rows = [];
    bytes = 0;
  };
  scanExport(scanFile(copy.path), o, (m, chatName, n) => {
    const ms = Date.parse(m.at);
    if (cut !== undefined && ms >= cut) {
      left += 1;
      return;
    }
    if (
      o.windows !== true &&
      db.hasExportSaying(
        { ...m, chat, chatName, fromMe: m.fromMe ? 1 : 0 },
        SAME_WITHIN
      )
    ) {
      return;
    }
    const size = Buffer.byteLength(m.text);
    if (
      rows.length >= EXPORT_BATCH_MESSAGES ||
      (rows.length > 0 && bytes + size > EXPORT_BATCH_BYTES)
    ) {
      flush();
    }
    rows.push({
      ...m,
      chat,
      chatName,
      fromMe: m.fromMe ? 1 : 0,
      id: `export:${copy.id}/${ms}/${n + 1}`,
      media: "",
      seenAt: o.seenAt,
      type: 0,
    });
    bytes += size;
  });
  flush();
  return { added, left };
};
const freshCopiesOf = (
  tried: Set<string>,
  copies: string,
  slice: number
): { id: string; name?: string; path: string }[] => {
  if (!existsSync(copies)) {
    tried.clear();
    return [];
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
  return onDisk
    .filter((c) => !tried.has(c.id))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, slice);
};
/**
 * Reads each copy in `imports/whatsapp/` not in `tried` and writes its
 * messages as export rows. Windows live sync can have gaps and exports have no stable cross-file message key,
 * so only exact file/row retries are suppressed there. On Mac (`export:<hex>/<ms>/<n>`, chat `export:<hex>`): only those before the archive's own copy
 * of that chat begins (`cutOf`; a chat it doesn't hold, all of them),
 * and none another export already holds (the same side, sender and words within `SAME_WITHIN`: a later export of the
 * same chat adds only what is new). Each copy's wall times are read in the zone of when it was copied (`atWallOf`).
 * Insert only, bounded committed batches; row ids make partial retries idempotent. Only completion or a recorded shape refusal enters `tried`;
 * it keeps only copies still on disk, so it never outgrows the folder. At most `slice` copies a pass: the rest the next.
 */
export const importWhatsappExports = (
  tried: Set<string>,
  o: {
    archive?: string;
    atWallOf: (copiedAt: string) => AtWall;
    copies?: string;
    windows?: boolean;
    ownerNames: string[];
  },
  slice = EXPORT_SLICE
): WhatsappImport => {
  const windows = o.windows ?? WINDOWS;
  const fresh = freshCopiesOf(tried, o.copies ?? whatsappCopiesDir(), slice);
  if (fresh.length === 0) {
    return { added: 0, failed: [], left: 0 };
  }
  const seenAt = clock().toISOString();
  return withWhatsappArchive(o.archive ?? ARCHIVE, (db) => {
    const failed: ShapeReport[] = [];
    let added = 0;
    let left = 0;
    for (const copy of fresh) {
      try {
        const done = appendExportCopy(db, copy, {
          atWall: o.atWallOf(statSync(copy.path).mtime.toISOString()),
          name: copy.name,
          ownerNames: o.ownerNames,
          windows,
          seenAt,
        });
        added += done.added;
        left += done.left;
      } catch (error) {
        if (!(error instanceof ShapeReport)) {
          throw error;
        }
        failed.push(error);
      }
      tried.add(copy.id);
    }
    return { added, failed, left };
  });
};

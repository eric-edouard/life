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
import { ShapeReport, shapeOf } from "../core/shape-report";
import { ARCHIVE, archivedMessageId } from "./archived";
import { SAME_WITHIN } from "./instagram-export";
import {
  openWhatsapp,
  phoneOf,
  readWhatsappLinks,
  WHATSAPP_OMISSION,
  whatsappPhoneDigits,
  whatsappSecondOf,
  whatsappSenderMatch,
} from "./whatsapp";

import {
  type AtWall,
  parseWhatsappLines,
  whatsappCopiesDir,
  whatsappCopyFiles,
  whatsappCopyOf,
} from "./whatsapp-copy";

// WhatsApp's own export of a chat ("Export chat", from the phone): a `.txt` of lines, without or with media. A line
// is a message (`[DD/MM/YYYY, HH:MM:SS] Name: text` on an iPhone, `DD/MM/YYYY, HH:MM - Name: text` on Android, a 12h
// clock too), a system line (no name), or a continuation of the message above. Its wall times are in the phone's zone
// when it exported, read as Life's zone when the copy was made. The copy is kept as it came in `imports/whatsapp/`, and its messages land in the WhatsApp archive as export
// rows (`docs/glossary.md`), like Instagram's: the archiver reads them as messages, never as arrivals.

/** One message of an export, as the archive's row says it. */
export interface ExportedMessage {
  at: string;
  fromMe: boolean;
  minuteOnly: boolean;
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
export const chatNameOf = (path: string) =>
  NAMED_CHAT.exec(basename(path))?.[1]?.trim();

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
  const said = parseWhatsappLines(text, o.atWall);
  const count = new Map<string, number>();
  for (const s of said) {
    count.set(s.senderName, (count.get(s.senderName) ?? 0) + 1);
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
      ...s,
      fromMe: s.senderName === owner,
      sender: s.senderName === owner ? "me" : s.senderName,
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
    name: chatNameOf(path),
  });

/**
 * An export kept as it came at `imports/whatsapp/<12 hex of its sha256> <chat's name>.txt` (the name only the file or
 * folder gave, so the copy keeps it): never rewritten, the same bytes being one copy.
 */
export function copyWhatsappExport(from: string, copies = whatsappCopiesDir()) {
  const text = chatFileOf(from);
  const bytes = readFileSync(text);
  const hex = digest("sha256", bytes, 12);
  const name = chatNameOf(text) ?? chatNameOf(from);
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

/** Added messages and safe reports about unreadable copies or unknown export shapes. */
export interface WhatsappImport {
  added: number;
  failed: ShapeReport[];
}

const INSERT = `insert or ignore into messages
  (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
  values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

interface ArchivedMessage {
  at: string;
  chat: string;
  chatName: string | null;
  fromMe: number;
  id: string;
  sender: string | null;
  senderName: string | null;
  text: string;
}

/** Generic omissions are only comparable verbatim between exports of an independently verified chat. */
function sayingOf(
  m: Pick<ArchivedMessage, "at" | "text" | "senderName"> & {
    fromMe: number | boolean;
  }
) {
  const words = [Number(m.fromMe), m.text];
  return JSON.stringify(
    WHATSAPP_OMISSION.test(m.text) ? [...words, m.at, m.senderName] : words
  );
}

function timedLines(messages: ExportedMessage[]) {
  const counts = new Map<string, number>();
  function next(key: string) {
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    return occurrence;
  }
  return messages.map((m, index) => {
    const words = [m.senderName, m.fromMe, m.text];
    const key = JSON.stringify([m.at, m.minuteOnly, ...words]);
    const minuteKey = JSON.stringify([m.at.slice(0, 16), ...words]);
    const ms = Date.parse(m.at);
    return {
      ...m,
      first: m.minuteOnly ? ms : ms - SAME_WITHIN,
      index,
      key,
      last: ms + (m.minuteOnly ? 59_999 : SAME_WITHIN),
      minuteKey,
      minuteOccurrence: next(minuteKey),
      ms,
      occurrence: next(key),
    };
  });
}

type Line = ReturnType<typeof timedLines>[number];
type Candidate = ArchivedMessage & {
  ms: number;
  original?: Line;
  copy?: string;
  index: number;
  unreadable: boolean;
};

const minuteOf = (ms: number) => Math.floor(ms / 60_000) * 60_000;
const earliestCandidate = (m: Line) => Math.min(m.first, minuteOf(m.ms));

function candidateOf(
  row: ArchivedMessage,
  readCopy: ReadCopy,
  retry: Set<string>
): Candidate {
  const [copy, , number] = row.id.startsWith("export:")
    ? row.id.slice(7).split("/")
    : [];
  const index = Number(number) - 1;
  const original = copy ? readCopy(copy)?.lines[index] : undefined;
  return {
    ...row,
    copy,
    index,
    ms: Date.parse(row.at),
    original,
    unreadable: !!copy && !original && retry.has(copy),
  };
}

/** Rows come from SQLite in time order. Only visit repetitions within the line's actual precision. */
function* candidatesIn(rows: Candidate[], m: Line) {
  let lo = 0;
  let hi = rows.length;
  const first = earliestCandidate(m);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((rows[mid] as Candidate).ms < first) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  for (let i = lo; i < rows.length; i += 1) {
    const row = rows[i] as Candidate;
    if (row.ms > m.last) {
      break;
    }
    yield row;
  }
}

interface Pair {
  lines: Line[];
  occurrence?: number;
  rank: number;
  row: Candidate;
}

/** All versions share one ID. Tied versions may identify the same group, but never two different speakers or texts. */
function bestClaim(versions: Pair[]) {
  const rank = versions.reduce((lowest, p) => Math.min(lowest, p.rank), 4);
  const best = versions.filter((p) => p.rank === rank);
  const first = best[0] as Pair;
  return best.every((p) => p.lines === first.lines) ? [first] : [];
}

function matchRank(line: Line, row: Candidate) {
  const sender = whatsappSenderMatch(line, row);
  if (sender === false) {
    return;
  }
  const sameMinute = minuteOf(line.ms) === row.ms;
  const minuteOnly = row.original?.minuteOnly || (row.unreadable && sameMinute);
  if (minuteOnly ? !sameMinute : row.ms < line.first) {
    return;
  }
  const exact =
    !(minuteOnly || line.minuteOnly) &&
    whatsappSecondOf(line.ms) === whatsappSecondOf(row.ms);
  return (sender ? 0 : 2) + (exact ? 0 : 1);
}

function pairsOf(lines: Line[], held: Candidate[]) {
  const groups = Map.groupBy(lines, (m) => m.key);
  const minutes = Map.groupBy(lines, (m) => m.minuteKey);
  const bySaying = Map.groupBy(
    held.filter((m) => !WHATSAPP_OMISSION.test(m.text) || m.copy),
    sayingOf
  );
  const pairs: Pair[] = [];
  for (const group of groups.values()) {
    const m = group[0] as Line;
    for (const row of candidatesIn(bySaying.get(sayingOf(m)) ?? [], m)) {
      const rank = matchRank(m, row);
      if (rank === undefined) {
        continue;
      }
      const old = row.original;
      let occurrence = old?.key === m.key ? old.occurrence : undefined;
      if (
        old &&
        old.minuteKey === m.minuteKey &&
        old.minuteOnly !== m.minuteOnly
      ) {
        // A finer clock distinguishes identical words inside the minute. Their order in each original still holds.
        const target = minutes.get(m.minuteKey)?.[old.minuteOccurrence];
        if (target?.key !== m.key) {
          continue;
        }
        ({ occurrence } = target);
      }
      pairs.push({ lines: group, occurrence, rank, row });
    }
  }
  return pairs;
}

interface ParsedCopy {
  chatName: string | null;
  lines: Line[];
}

type ReadCopy = (id: string) => ParsedCopy | undefined;

/** Use the original line's occurrence when known. The app's unnumbered rows take the earliest available slots. */
function coveredLines(claims: Pair[]) {
  const covered = new Map<Line, Candidate>();
  for (const [group, matches] of Map.groupBy(claims, (p) => p.lines)) {
    const unplaced = matches.filter(({ row, occurrence }) => {
      if (occurrence === undefined) {
        return true;
      }
      const line = group[occurrence];
      if (line) {
        covered.set(line, row);
      }
      return false;
    });
    const remaining = group.filter((m) => !covered.has(m));
    let next = 0;
    for (const rank of [0, 1, 2, 3]) {
      const ranked = unplaced.filter((p) => p.rank === rank);
      const slots = remaining.length - next;
      // Interchangeable live IDs still cover the available lines. Different tied instants cannot supply a unique anchor.
      if (
        ranked.length > slots &&
        ranked.some(
          (p) =>
            whatsappSecondOf(p.row.ms) !==
            whatsappSecondOf((ranked[0] as Pair).row.ms)
        )
      ) {
        break;
      }
      for (const { row } of ranked.slice(0, slots)) {
        covered.set(remaining[next] as Line, row);
        next += 1;
      }
    }
  }
  return covered;
}

/** Three assigned pairs must differ on both clocks. An earlier choice may need to move to free a time. */
function hasThreeAnchors(pairs: Iterable<readonly [Line, Candidate]>) {
  const times = new Map<number, Set<number>>();
  for (const [line, row] of pairs) {
    if (!WHATSAPP_OMISSION.test(row.text)) {
      const options = times.get(line.ms) ?? new Set<number>();
      options.add(row.ms);
      times.set(line.ms, options);
    }
  }
  const assigned = new Map<number, number>();
  function assign(source: number, tried: Set<number>): boolean {
    for (const time of times.get(source) ?? []) {
      if (tried.has(time)) {
        continue;
      }
      tried.add(time);
      const previous = assigned.get(time);
      if (previous === undefined || assign(previous, tried)) {
        assigned.set(time, source);
        return true;
      }
    }
    return false;
  }
  for (const source of times.keys()) {
    if (assign(source, new Set()) && assigned.size === 3) {
      return true;
    }
  }
  return false;
}

function hasIdentifyingTimes(lines: Line[]) {
  return (
    new Set(
      lines.filter((m) => !WHATSAPP_OMISSION.test(m.text)).map((m) => m.ms)
    ).size >= 3
  );
}

function matchingChat(
  lines: Line[],
  held: ArchivedMessage[],
  readCopy: ReadCopy,
  retry: Set<string>
) {
  const pairs = pairsOf(
    lines,
    held.map((row) => candidateOf(row, readCopy, retry))
  );
  const byChat = Map.groupBy(pairs, (p) => p.row.chat);
  if (!hasIdentifyingTimes(pairs.map((p) => p.lines[0] as Line))) {
    return;
  }
  let needsCopy = false;
  // Old importers stored each cumulative tail under its own copy ID. Only full, nested prefixes prove that link.
  const prefixes = [...byChat]
    .flatMap(([chat, matches]) => {
      if (!chat.startsWith("export:")) {
        return [];
      }
      const id = chat.slice(7);
      const old = readCopy(id)?.lines;
      if (!old && retry.has(id)) {
        // A retained line at another position disproves a nested prefix even while its file is unreadable.
        const own = matches.filter((p) => p.row.copy === id);
        const possible = new Set(
          own
            .filter((p) => lines[p.row.index]?.key === p.lines[0]?.key)
            .map((p) => p.row.id)
        );
        if (own.every((p) => possible.has(p.row.id))) {
          needsCopy = true;
        }
      }
      if (
        !old ||
        old.length > lines.length ||
        !old.every((m, i) => m.key === lines[i]?.key)
      ) {
        return [];
      }
      return hasIdentifyingTimes(old) ? [{ chat, length: old.length }] : [];
    })
    .sort((a, b) => a.length - b.length || a.chat.localeCompare(b.chat));
  const root = prefixes[0]?.chat;
  const family = new Set(prefixes.map((p) => p.chat));
  const chats = Map.groupBy(pairs, (p) =>
    root && family.has(p.row.chat) ? root : p.row.chat
  );
  const winners = [...chats].flatMap(([chat, matches]) => {
    // A missing line number can split one rounded anchor across two seconds. Check its possible placement before choosing claims.
    if (
      matches.some((p) => p.row.unreadable) &&
      hasThreeAnchors(matches.map((p) => [p.lines[0] as Line, p.row]))
    ) {
      needsCopy = true;
      return [];
    }
    const claims = [...Map.groupBy(matches, (p) => p.row.id).values()].flatMap(
      bestClaim
    );
    // A live ID has no export line number. Copies can also describe the same occurrence as one another.
    const origins = Map.groupBy(claims, ({ row }) => row.copy ?? "live");
    const covered = [...origins.values()].map(coveredLines);
    if (!hasThreeAnchors(covered.flatMap((origin) => [...origin]))) {
      return [];
    }
    return [
      {
        chat,
        chatName: matches.find((p) => p.row.chatName)?.row.chatName,
        covered: new Set(covered.flatMap((origin) => [...origin.keys()])),
      },
    ];
  });
  if (needsCopy) {
    return "retry";
  }
  return winners.length === 1 ? winners[0] : undefined;
}

/** Reconcile each copy's numbered lines. Earlier inserts in the transaction are available to the next copy. */
export function importWhatsappExports(
  tried: Set<string>,
  o: {
    archive?: string;
    atWallOf: (copiedAt: string) => AtWall;
    copies?: string;
    ownerNames: string[];
  }
): WhatsappImport {
  const copies = o.copies ?? whatsappCopiesDir();
  if (!existsSync(copies)) {
    return { added: 0, failed: [] };
  }
  const files = whatsappCopyFiles(copies);
  const fresh = files.filter((c) => !tried.has(c.id));
  if (fresh.length === 0) {
    return { added: 0, failed: [] };
  }
  const seenAt = clock().toISOString();
  const { archive = ARCHIVE } = o;
  const db = openWhatsapp(archive);
  const failed: ShapeReport[] = [];
  const byId = new Map(files.map((c) => [c.id, c]));
  const parsed = new Map<string, ParsedCopy | undefined>();
  const retry = new Set<string>();
  function readCopy(id: string): ParsedCopy | undefined {
    const copy = byId.get(id);
    if (!copy || parsed.has(id)) {
      return parsed.get(id);
    }
    parsed.set(id, undefined);
    let bytes: string;
    let copiedAt: string;
    try {
      bytes = readFileSync(copy.path, "utf8");
      copiedAt = statSync(copy.path).mtime.toISOString();
    } catch {
      failed.push(shapeOf("whatsapp-txt", { counts: { unreadable: 1 } }));
      retry.add(id);
      return;
    }
    try {
      const read = parseWhatsappExport(bytes, {
        atWall: o.atWallOf(copiedAt),
        name: copy.name,
        ownerNames: o.ownerNames,
      });
      const result = {
        chatName: read.chatName,
        lines: timedLines(read.messages),
      };
      parsed.set(id, result);
      return result;
    } catch (error) {
      if (error instanceof ShapeReport) {
        failed.push(error);
      } else if (error instanceof RangeError) {
        failed.push(shapeOf("whatsapp-txt", { counts: { invalidTime: 1 } }));
        retry.add(id);
      } else {
        throw error;
      }
    }
  }
  try {
    const own = db.query<{ id: string }, [string]>(
      "select id from messages where id glob ?"
    );
    const held = db.query<ArchivedMessage, [string, string, string, string]>(
      `select at, chat, chatName, fromMe, id, sender, senderName, text from messages
        where at between ? and ? and chat is not null and type not in (6, 8, 14, 59)
        and chat not like '%@newsletter' and chat not like '%@broadcast'
        and id not glob ? and text <> '' and text in (select value from json_each(?))
        order by at, id`
    );
    const insert = db.prepare(INSERT);
    const added = db.transaction(() => {
      let count = 0;
      for (const copy of fresh) {
        const read = readCopy(copy.id);
        if (!read) {
          continue;
        }
        const chat = `export:${copy.id}`;
        const pattern = `${chat}/*`;
        // Same immutable bytes, same line number, even if a previous parser used a different zone.
        const existing = new Set(
          own.all(pattern).map((r) => Number(r.id.split("/").at(-1)))
        );
        const { lines } = read;
        const unwritten = lines.filter((m) => !existing.has(m.index + 1));
        if (unwritten.length === 0) {
          continue;
        }
        const first = lines.reduce(
          (lo, m) => Math.min(lo, earliestCandidate(m)),
          Number.POSITIVE_INFINITY
        );
        const last = lines.reduce(
          (hi, m) => Math.max(hi, m.last),
          Number.NEGATIVE_INFINITY
        );
        const links = readWhatsappLinks(
          db,
          new Date(first),
          new Date(last + 1),
          (id, index) => readCopy(id)?.lines[index]
        );
        const destination = whatsappPhoneDigits(copy.name);
        const evidence = held
          .all(
            new Date(first).toISOString(),
            new Date(last).toISOString(),
            pattern,
            JSON.stringify([...new Set(lines.map((m) => m.text))])
          )
          .filter((row) => {
            if (links.has(archivedMessageId("whatsapp", row.chat, row.id))) {
              return false;
            }
            if (!destination) {
              return true;
            }
            const other = whatsappPhoneDigits(
              row.chat.startsWith("export:")
                ? (byId.get(row.chat.slice(7))?.name ?? row.chatName)
                : (phoneOf(row.chat) ?? row.chatName)
            );
            return (
              !row.chat.endsWith("@g.us") && (!other || other === destination)
            );
          });
        const match = matchingChat(lines, evidence, readCopy, retry);
        if (match === "retry") {
          retry.add(copy.id);
          continue;
        }
        const missing = unwritten.filter((m) => !match?.covered.has(m));
        for (const m of missing) {
          count += insert.run(
            `${chat}/${m.ms}/${m.index + 1}`,
            match?.chat ?? chat,
            match?.chatName ?? read.chatName,
            m.sender,
            m.senderName,
            Number(m.fromMe),
            m.at,
            0,
            m.text,
            "",
            seenAt
          ).changes;
        }
      }
      return count;
    })();
    for (const id of parsed.keys()) {
      if (retry.has(id)) {
        tried.delete(id);
      } else {
        tried.add(id);
      }
    }
    return { added, failed };
  } finally {
    db.close();
  }
}

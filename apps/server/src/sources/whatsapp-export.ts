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
import type { ShapeReport } from "../core/shape-report";
import { ARCHIVE, archivedMessageId } from "./archived";

import { openWhatsapp, readWhatsappLinks, whatsappHandleOf } from "./whatsapp";
import {
  type AtWall,
  parseWhatsappLines,
  readWhatsappCopy,
  whatsappCopiesDir,
  whatsappCopyFiles,
  whatsappCopyOf,
} from "./whatsapp-copy";
import {
  type ArchivedMessage,
  acceptsWhatsappDirect,
  bestClaim,
  type Candidate,
  candidateOf,
  coveredLines,
  type ExportedMessage,
  earliestCandidate,
  type Line,
  type ParsedCopy,
  pairsOf,
  phoneOf,
  type ReadCopy,
  timedLines,
  WHATSAPP_OMISSION,
  WHATSAPP_TEXT_TYPES,
  whatsappParticipants,
  whatsappPhoneDigits,
} from "./whatsapp-occurrence";

// WhatsApp's own export of a chat ("Export chat", from the phone): a `.txt` of lines, without or with media. A line
// is a message (`[DD/MM/YYYY, HH:MM:SS] Name: text` on an iPhone, `DD/MM/YYYY, HH:MM - Name: text` on Android, a 12h
// clock too), a system line (no name), or a continuation of the message above. Its wall times are in the phone's zone
// when it exported, read as Life's zone when the copy was made. The copy is kept as it came in `imports/whatsapp/`, and its messages land in the WhatsApp archive as export
// rows (`docs/glossary.md`), like Instagram's: the archiver reads them as messages, never as arrivals.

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
  retry: Set<string>,
  established?: string
) {
  const pairs = pairsOf(
    lines,
    held.map((row) => candidateOf(row, readCopy, retry))
  );
  const byChat = Map.groupBy(pairs, (p) => p.row.chat);
  // Own numbered rows were excluded from the candidates. Check that chat's copy before pooling other prefixes.
  if (established?.startsWith("export:") && !byChat.has(established)) {
    byChat.set(established, []);
  }
  if (
    !(established || hasIdentifyingTimes(pairs.map((p) => p.lines[0] as Line)))
  ) {
    return;
  }
  let needsCopy = false;
  // Old importers stored each cumulative tail under its own copy ID. Only full, nested prefixes prove that link.
  const prefixes = [...byChat]
    .flatMap(([chat, matches]) => {
      if (
        !chat.startsWith("export:") ||
        (established && !established.startsWith("export:"))
      ) {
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
  const knownChat = established && family.has(established) ? root : established;
  const winners = [...chats].flatMap(([chat, matches]) => {
    if (knownChat && chat !== knownChat) {
      return [];
    }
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
    if (
      !(knownChat || hasThreeAnchors(covered.flatMap((origin) => [...origin])))
    ) {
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

/** Keep one claim per occurrence; a proven citation retains the original's wording across native edits. */
function occurrenceEvidence(
  rows: ArchivedMessage[],
  links: ReturnType<typeof readWhatsappLinks>
) {
  const original = new Map<string, string>();
  for (const row of rows) {
    const id = archivedMessageId("whatsapp", row.chat, row.id);
    const live = links.claims.get(id);
    if (live && links.citations.get(live)?.id === id) {
      original.set(live, row.text);
    }
  }
  return rows.filter((row) => {
    const ref = archivedMessageId("whatsapp", row.chat, row.id);
    row.citedText = original.get(ref);
    return !links.claims.has(ref);
  });
}

/** A newly named, international number supplies a durable direct chat. Keep a conflicting overlap under its copy. */
function explicitDirectChat(
  name: string | undefined,
  participants: Set<string>,
  rows: ArchivedMessage[]
) {
  const phone = whatsappPhoneDigits(name);
  if (
    !(name?.startsWith("+") && phone) ||
    phone.length < 7 ||
    !acceptsWhatsappDirect(phone, participants)
  ) {
    return;
  }
  const chat = `${phone}@s.whatsapp.net`;
  return !rows.length || rows.some((row) => row.chat === chat)
    ? chat
    : undefined;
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
    const read = readWhatsappCopy(copy.path, (text, copiedAt) =>
      parseWhatsappExport(text, {
        atWall: o.atWallOf(copiedAt),
        name: copy.name,
        ownerNames: o.ownerNames,
      })
    );
    if ("report" in read) {
      failed.push(read.report);
      if (read.retry) {
        retry.add(id);
      }
      return;
    }
    const result = {
      chatName: read.value.chatName,
      lines: timedLines(read.value.messages),
    };
    parsed.set(id, result);
    return result;
  }
  try {
    const own = db.query<
      Pick<ArchivedMessage, "chat" | "chatName" | "id">,
      [string]
    >("select chat, chatName, id from messages where id glob ?");
    const held = db.query<ArchivedMessage, [string, string, string, string]>(
      `select at, chat, chatName, fromMe, id, sender, senderName, text from messages
        where at between ? and ? and chat is not null and type in ${WHATSAPP_TEXT_TYPES}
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
        const written = own.all(pattern);
        const existing = new Set(
          written.map((r) => Number(r.id.split("/").at(-1)))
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
        const participants = whatsappParticipants(lines);
        const compatible = (
          row: Pick<ArchivedMessage, "chat" | "chatName">
        ) => {
          if (
            whatsappHandleOf(row.chat) &&
            !acceptsWhatsappDirect(whatsappPhoneDigits(row.chat), participants)
          ) {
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
        };
        const established = written.every(
          (r) => r.chat === written[0]?.chat && compatible(r)
        )
          ? written[0]
          : undefined;
        const rows = held.all(
          new Date(first).toISOString(),
          new Date(last).toISOString(),
          pattern,
          JSON.stringify([...new Set(lines.map((m) => m.text))])
        );
        const destinationChat =
          established?.chat ??
          explicitDirectChat(copy.name, participants, rows);
        const evidence = occurrenceEvidence(rows.filter(compatible), links);
        const match = matchingChat(
          lines,
          evidence,
          readCopy,
          retry,
          destinationChat
        );
        if (match === "retry") {
          retry.add(copy.id);
          continue;
        }
        const missing = unwritten.filter((m) => !match?.covered.has(m));
        for (const m of missing) {
          count += insert.run(
            `${chat}/${m.ms}/${m.index + 1}`,
            destinationChat ?? match?.chat ?? chat,
            established?.chatName ?? match?.chatName ?? read.chatName,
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
